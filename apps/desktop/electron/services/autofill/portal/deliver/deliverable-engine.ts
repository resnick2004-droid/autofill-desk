import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { parseInlineMarkup, parseMarkup, runsPlainText } from '../../format/markup'
import { docxBlocksXml, docxLinkRelsXml, docxNumberingXml, docxRunsXml, newDocxContext, pptxNotesParasXml, pptxRunsXml, type DocxBodyStyle } from '../../format/markup-office'
import { deliverablesRoot } from './deliverables-root'
import { basename, join } from 'path'
import { deflateRawSync } from 'zlib'
import { auditDeliverableFiles, type IntegrityFinding, type IntegrityReport } from './output-integrity'
import { exportDeliverablePdf } from './pdf-exporter'
import { buildRichPptxBuffer } from './pptx-builder'
import type { DeckThemeId } from './pptx-themes'
import { buildXlsxBuffer, extractQuantTablesFromBlueprint } from './xlsx-builder'
import { buildStatedFormatBlock, docxLayoutFor, isNothingStated, type DocxLayout, type StatedFormat } from './stated-format'
import { Type, type Schema } from '@google/genai'
import type {
  CourseHandIn,
  DeliverableReferenceCounts,
  PortalDeliverableKind,
  PortalDeliverableSummary,
  PortalWorkLane,
  RefineCritiqueTag,
  WritingVoiceProfile
} from '@copilot/shared'
import type { DomPageSnapshot } from '../../browser/types'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { detectOpenWritingTask } from '../writing/open-writing'
import { formatGenreBlueprintBlock, selectGenreBlueprint } from '../writing/genre-blueprints'
import { lintAcademicProse } from '../writing/prose-linter'
import {
  analyzeProseMetrics,
  buildMetricPolishInstruction,
  shouldKeepMetricPolish
} from '../writing/prose-metrics'
import { auditBodyGrounding } from '../writing/grounding-audit'
import { formatStudentAngleBlock, synthesizeStudentAngle, type VisualLanguageId } from '../writing/student-angle'
import { buildTaskSkillPack, computePresentationPacing } from '../writing/skill-packs'
import { buildEvidenceAnchoredOutline, formatEvidenceOutlineBlock } from '../writing/evidence-outline'
import { computeVoiceFidelityScore } from '../../quality/quality-grader'
import { isAdministrativeSource, unitNumberOf } from '../course/course-span'
import { COURSE_PACKAGE_CHAR_BUDGET, STUDENT_NOTES_SOURCE_KIND } from '../course/course-source'
import { fileKindOfTypes, handInRoute, type HandInRoute } from '../course/hand-in'
import { detectProviderFromKey, generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import {
  computeRateLimitWaitMs,
  transientRetryDelayMs,
  MAX_RATE_LIMIT_WAITS,
  MAX_TRANSIENT_RETRIES,
  isRateLimitError,
  isTransientOverload,
  waitWithCountdown
} from '../../rate-limit'
import { buildWritingVoiceBlock, countWords, detectWritingRegister, polishWithVoiceFidelity } from '../../voice-engine'
import { buildBaselineHumanVoiceBlock } from '../writing/baseline-voice'
import { isEvalMode } from '../../eval/eval-mode'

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

const COMMENT_FIELD_RE =
  /\b(comment|comments|note to instructor|optional note|message to instructor|submission comment|additional notes?|add a comment)\b/i
const PROCTORED_OR_STUDENT_ONLY_RE =
  /\b(proctor(?:ed|ing|io)?|lockdown\s*browser|respondus|honorlock|examplify|examsoft|proctoru|webcam\s*monitor(?:ing|ed)?|launch\s+lockdown|requires\s+proctoring|in-?person\s+(?:final\s+)?(?:exam|midterm|test|assessment)|oral\s+exam|physical\s+lab|wet\s+lab|sso\s+sign-?in|sign-?in\s+wall|login\s+wall)\b/i
const SLIDE_DECK_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|\bslides\b|keynote|pitch\s*deck|google\s*slides)\b/i
const PRESENTATION_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|slides?|presentation|keynote|pitch\s*deck|google\s*slides)\b/i
const PAPER_RE =
  /\b(essay|research\s*paper|term\s*paper|lab\s*report|report|literature\s*review|case\s*study|memo|\.docx\b|docx|\.pdf\b|word\s*document|written\s*paper|(?:reflection|short|final|response|reaction|position|critical|analytical|argumentative|policy|seminar|midterm)\s*paper)\b/i
const PAPER_UPLOAD_META_RE =
  /\b(file\s+upload|dropbox|essay|research\s*paper|term\s*paper|lab\s*report|case\s*study|literature\s*review|written\s*paper|reflection\s*paper|\.docx\b|\.pdf\b)\b/i
const RECORDING_RE =
  /\b(video\s*(?:recording|assignment|submission|pitch|reflection|response)|record\s+(?:a\s+)?(?:video|presentation|yourself|audio)|webcam\s*record(?:er|ing)?|record\s+from\s+webcam|panopto|bongo|\bflip\b|flipgrid|voicethread|narrated|spoken\s*(?:presentation|pitch)|audio\s*reflection|5-minute\s*spoken|\.mp4\b|\.mov\b|\.webm\b|\.m4a\b|\.mp3\b)\b/i
/** A title that says outright the work is done in writing, whatever else it names. */
const WRITTEN_WORK_TITLE_RE = /\b(?:written|in\s+writing|text\s+(?:repl(?:y|ies)|posts?|responses?|reflections?))\b/i
const FILE_UPLOAD_TEXT_RE =
  /\b(add\s+a\s+file|upload\s+(?:your\s+)?(?:file|submission|slides?|paper|deck|document|video|audio|recording)|drop\s+files?\s+here|accepted\s+file\s+types|\.pptx|\.docx|\.pdf|\.mp4|\.mov)\b/i
const INTERACTIVE_TEXT_TYPE_RE =
  /\b(discussion\s*(?:board|post|forum)?|bulletin\s*(?:post|board)?|online\s+quiz|timed\s+quiz|multiple\s+choice|adaptive\s+module|homework|problem\s+set|checkpoint)\b/i

/**
 * Universal 3-Lane Work-Splitting classifier (zero LMS or vendor hardcoding).
 * Categorizes any university task into:
 * - `student-only`: Proctored/LockDown/in-person exams, physical labs, or SSO walls
 * - `copilot-prep`: Video/audio recordings, slide presentations, or file-upload papers/reports
 * - `fillable`: Interactive online homework, quizzes, adaptive modules, discussions, short answers
 */
export function classifyWorkLaneFromMetadata(item: {
  title: string
  itemType?: string
  summary?: string
  importanceReason?: string
  /** How the work is handed in, from course data (portal/course/hand-in.ts); decides when present. */
  handIn?: CourseHandIn[]
  handInFileTypes?: string[]
}): WorkLaneClassification {
  const route = handInRoute(item.handIn)
  if (route) return laneFromHandIn(route, item)
  return laneFromWords(item)
}

const FILLABLE_LANE: WorkLaneClassification = {
  workLane: 'fillable',
  appPartHint: 'Solves & fills answers (Review First)',
  studentPartHint: 'Review filled answers & submit (or switch to Fill and Submit)'
}

/**
 * The lane when the course data states the hand-in: typed text or a post is written on the page; a
 * file only is a file to prepare (its kind from the allowed types, else from the words, else a
 * paper); a quiz is answered unless it is proctored; text-or-file keeps the words' choice between a
 * file and the page, never a third.
 */
function laneFromHandIn(route: HandInRoute, item: Parameters<typeof classifyWorkLaneFromMetadata>[0]): WorkLaneClassification {
  const words = laneFromWords(item)
  if (route === 'writing') return { ...FILLABLE_LANE, appPartHint: 'Writes the piece in the page’s editor (Review First)', studentPartHint: 'Review the written piece & submit it yourself' }
  if (route === 'quiz') return words.workLane === 'student-only' ? words : FILLABLE_LANE
  if (route === 'either') return words.workLane === 'copilot-prep' ? words : FILLABLE_LANE
  // A file only
  const typesKind = fileKindOfTypes(item.handInFileTypes)
  if (words.workLane === 'copilot-prep' && !typesKind) return words
  if (typesKind === 'presentation') return { workLane: 'copilot-prep', appPartHint: 'Builds .pptx slides & Teleprompter script', studentPartHint: 'Review slides, present or record & upload' }
  if (typesKind === 'recording') return { workLane: 'copilot-prep', appPartHint: 'Writes Teleprompter script & cue sheet', studentPartHint: 'Record video/audio & upload file' }
  return { workLane: 'copilot-prep', appPartHint: 'Drafts formatted .docx paper & citations', studentPartHint: 'Review draft & upload final file' }
}

function laneFromWords(item: { title: string; itemType?: string; summary?: string; importanceReason?: string }): WorkLaneClassification {
  const titleAndType = `${item.title || ''} ${item.itemType || ''}`
  const hay = `${titleAndType} ${item.summary || ''} ${item.importanceReason || ''}`

  if (PROCTORED_OR_STUDENT_ONLY_RE.test(hay)) {
    return {
      workLane: 'student-only',
      appPartHint: 'Prepares study guide & formula sheet',
      studentPartHint: 'Take proctored/in-person exam personally'
    }
  }

  const wantsSlideDeck = SLIDE_DECK_RE.test(hay)
  const wantsPresentation = PRESENTATION_RE.test(hay)
  const wantsRecording = RECORDING_RE.test(hay)
  const wantsPaperUpload = PAPER_UPLOAD_META_RE.test(hay)

  if (wantsRecording && !wantsSlideDeck && !PAPER_RE.test(titleAndType)) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Writes Teleprompter script & cue sheet',
      studentPartHint: 'Record video/audio & upload file'
    }
  }

  if (wantsPresentation) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Builds .pptx slides & Teleprompter script',
      studentPartHint: 'Review slides, present or record & upload'
    }
  }

  if (wantsPaperUpload && !INTERACTIVE_TEXT_TYPE_RE.test(item.itemType || '')) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Drafts formatted .docx paper & citations',
      studentPartHint: 'Review draft & upload final file'
    }
  }

  return {
    workLane: 'fillable',
    appPartHint: 'Solves & fills answers (Review First)',
    studentPartHint: 'Review filled answers & submit (or switch to Fill and Submit)'
  }
}

/**
 * Universal non-form deliverable & proctored-exam detector (zero hardcoded LMS selectors).
 * Identifies proctored/LockDown exams, video/audio recording tasks, and file-upload / presentation /
 * paper dropboxes so the form-filler NEVER touches LockDown exams or misfills optional "Comments" boxes.
 */
export function detectDeliverablePage(
  snapshot: DomPageSnapshot,
  meta?: {
    titleHint?: string
    itemTypeHint?: string
    /**
     * The assignment's instructions as the course itself holds them (module description, upload
     * folder), for a page that says almost nothing. Read like the page's own text.
     */
    instructionsHint?: string
    /**
     * How the work is handed in, from course data (portal/course/hand-in.ts). When it decides — a
     * file only, typed text or a post only, a quiz — it outranks every word rule below except the
     * proctored-exam gate; text-or-file keeps the word rules' choice.
     */
    handIn?: CourseHandIn[]
    handInFileTypes?: string[]
  }
): DeliverableDetectionResult {
  const combinedText = `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''} ${snapshot.title} ${snapshot.documentText.slice(0, 8000)} ${(meta?.instructionsHint || '').slice(0, 8000)}`
  const actionableFields = snapshot.fields || []
  const hasPerQuestionQuiz = (snapshot.stepSubmitGroups?.length ?? 0) > 0
  const hasOnlyCommentInputs =
    actionableFields.length === 0 ||
    actionableFields.every(
      (f) =>
        (f.kind === 'textarea' || f.kind === 'contenteditable' || f.kind === 'text') &&
        COMMENT_FIELD_RE.test(`${f.label} ${f.placeholder || ''}`)
    )

  // 1. Proctored / LockDown Browser / In-Person Exam safety gate (checked FIRST!)
  const isProctoredExam =
    !hasPerQuestionQuiz &&
    actionableFields.length <= 3 &&
    PROCTORED_OR_STUDENT_ONLY_RE.test(combinedText) &&
    !/\b(sso\s+sign-?in|sign-?in\s+wall|login\s+wall)\b/i.test(snapshot.title)

  if (isProctoredExam) {
    return {
      isDeliverablePage: true,
      kind: 'study-guide',
      hasFileUpload: false,
      hasOnlyCommentInputs,
      requiresRecording: false,
      isProctoredExam: true,
      requiresProctoring: true,
      reason:
        'Detected proctored / LockDown exam — blocked form-filler & Launch button; preparing study guide only.'
    }
  }

  const hasFileInputInText =
    FILE_UPLOAD_TEXT_RE.test(combinedText) ||
    Boolean((snapshot as DomPageSnapshot & { hasFileUpload?: boolean }).hasFileUpload)

  const wantsSlides = PRESENTATION_RE.test(combinedText)
  const wantsExplicitDeck = SLIDE_DECK_RE.test(combinedText)
  const wantsPaper = PAPER_RE.test(combinedText)
  const requiresRecording = RECORDING_RE.test(combinedText)

  let kind: PortalDeliverableKind = 'project'
  if (wantsSlides && wantsPaper) {
    kind = 'mixed'
  } else if (requiresRecording && !wantsExplicitDeck && !wantsPaper) {
    kind = 'video-script'
  } else if (wantsSlides) {
    kind = 'presentation'
  } else if (wantsPaper) {
    kind = 'paper'
  }
  // A page with nothing on it to act on (no fields, no upload control) is often mostly the course's
  // own menu, which names every other assignment ("Reflection Paper", "Presentation"). What the
  // item's own title and the course's instructions for it say outranks that wider text: when they
  // name a recording and no deck or paper, the task is a recording.
  const namedText = `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''} ${(meta?.instructionsHint || '').slice(0, 8000)}`
  if (
    actionableFields.length === 0 &&
    !hasFileInputInText &&
    RECORDING_RE.test(namedText) &&
    !SLIDE_DECK_RE.test(namedText) &&
    !PAPER_RE.test(namedText) &&
    // a title that says the work is written ("… (written replies)") stays a writing task
    !WRITTEN_WORK_TITLE_RE.test(meta?.titleHint || '')
  ) {
    kind = 'video-script'
  }

  // The course data states how the work is handed in (portal/course/hand-in.ts): that decides
  const route = handInRoute(meta?.handIn)
  if (route === 'file') {
    // A file only: always a file to prepare, whatever boxes the page shows (a comments box is never
    // the work). The kind: the allowed file types when they name one family, else the words, else a paper.
    const byTypes = fileKindOfTypes(meta?.handInFileTypes)
    const fileKind: PortalDeliverableKind = byTypes === 'presentation' ? 'presentation' : byTypes === 'recording' ? 'video-script' : kind === 'project' ? 'paper' : kind
    return {
      isDeliverablePage: true,
      kind: fileKind,
      hasFileUpload: true,
      hasOnlyCommentInputs,
      requiresRecording: fileKind === 'video-script',
      isProctoredExam: false,
      requiresProctoring: false,
      reason: `The course data says this is handed in as a file — preparing the ${fileKind}; the page's boxes are left alone.`
    }
  }
  if (route === 'writing' || route === 'quiz') {
    return {
      isDeliverablePage: false,
      kind,
      hasFileUpload: false,
      hasOnlyCommentInputs,
      requiresRecording: false,
      isProctoredExam: false,
      requiresProctoring: false,
      reason:
        route === 'quiz'
          ? 'The course data says this is a quiz (answered on the page, not a file).'
          : 'The course data says this is typed on the portal (written in a text box on the page, not a file).'
    }
  }

  // A to-do list page (its progress checkboxes were already removed and are never ticked) whose
  // task or entries describe a deck / paper / recording: build that deliverable from the task, the
  // list's own entries and the course's materials instead of treating the page as a form.
  if (
    snapshot.selfTracking?.todoChecklist &&
    actionableFields.length === 0 &&
    !hasPerQuestionQuiz &&
    (wantsSlides || wantsPaper || requiresRecording)
  ) {
    return {
      isDeliverablePage: true,
      kind,
      hasFileUpload: hasFileInputInText,
      hasOnlyCommentInputs: true,
      requiresRecording,
      isProctoredExam: false,
      requiresProctoring: false,
      reason: `Detected a to-do list for a ${kind} deliverable — its progress checkboxes are left untouched; building the deliverable instead.`
    }
  }

  // An open-writing task named by the checklist item itself (discussion post, journal entry…) is not
  // a recording/deck/paper deliverable just because the page chrome mentions one (e.g. a course
  // menu's "Video Assignment" tool) — unless the item's own title/type asks for that deliverable.
  const metaText = `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''}`
  if (
    !hasPerQuestionQuiz &&
    detectOpenWritingTask({ title: meta?.titleHint || '', itemType: meta?.itemTypeHint }).isWriting &&
    !RECORDING_RE.test(metaText) &&
    !PRESENTATION_RE.test(metaText) &&
    !PAPER_RE.test(metaText)
  ) {
    return {
      isDeliverablePage: false,
      kind,
      hasFileUpload: hasFileInputInText,
      hasOnlyCommentInputs,
      requiresRecording: false,
      isProctoredExam: false,
      requiresProctoring: false,
      reason: 'Open-writing task (written in a text box on the page, not a file deliverable).'
    }
  }

  const isVideoRecordingDeliverable =
    !hasPerQuestionQuiz && hasOnlyCommentInputs && kind === 'video-script' && requiresRecording

  const isFileUploadDeliverable =
    !hasPerQuestionQuiz &&
    hasFileInputInText &&
    hasOnlyCommentInputs &&
    (wantsSlides || wantsPaper || requiresRecording || actionableFields.length <= 2)

  // The item's own title names a paper or a deck, its page has nothing on it to act on, and the
  // course's own instructions for it were found: the work is that file, wherever it is handed in.
  // The kind comes from the title alone (the page's wider text may be the course menu).
  const titleNamesPaper = PAPER_RE.test(metaText)
  const titleNamesDeck = PRESENTATION_RE.test(metaText)
  const isTitledDeliverable =
    !hasPerQuestionQuiz &&
    actionableFields.length === 0 &&
    Boolean(meta?.instructionsHint?.trim()) &&
    (titleNamesPaper || titleNamesDeck) &&
    !RECORDING_RE.test(metaText) &&
    !WRITTEN_WORK_TITLE_RE.test(meta?.titleHint || '')
  if (isTitledDeliverable && !isVideoRecordingDeliverable && !isFileUploadDeliverable) {
    kind = titleNamesPaper && titleNamesDeck ? 'mixed' : titleNamesPaper ? 'paper' : 'presentation'
  }

  const isDeliverablePage = isVideoRecordingDeliverable || isFileUploadDeliverable || isTitledDeliverable

  // A file named by the title alone: a recording mentioned only in the page's wider text is not asked for
  const titledOnly = isTitledDeliverable && !isVideoRecordingDeliverable && !isFileUploadDeliverable
  return {
    isDeliverablePage,
    kind,
    hasFileUpload: hasFileInputInText,
    hasOnlyCommentInputs,
    requiresRecording: titledOnly ? false : requiresRecording,
    isProctoredExam: false,
    requiresProctoring: false,
    reason: isVideoRecordingDeliverable
      ? `Detected video/audio recording assignment (named by “${(combinedText.match(RECORDING_RE)?.[0] || '').slice(0, 40)}”) — blocked Comments misfill; writing Teleprompter script & cue sheet.`
      : isFileUploadDeliverable
        ? `Detected file-upload ${kind} deliverable — blocked Dropbox Comments misfill.`
        : isDeliverablePage
          ? `The title names a ${kind} and the course holds its instructions — preparing the file.`
        : 'Standard interactive form page.'
  }
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node ZIP Builder (valid standard ZIP with DEFLATE + CRC32)
// Produces real .pptx and .docx files with zero external npm dependencies!
// ---------------------------------------------------------------------------
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function createZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const dataBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8')
    const compressed = deflateRawSync(dataBuf)
    const crc = crc32(dataBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed
    localHeader.writeUInt16LE(0, 6) // Flags
    localHeader.writeUInt16LE(8, 8) // Compression method: DEFLATE
    localHeader.writeUInt16LE(0, 10) // Mod time
    localHeader.writeUInt16LE(0, 12) // Mod date
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(dataBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central dir header signature
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(dataBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function xmlEsc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// ---------------------------------------------------------------------------
// Publication-Grade OOXML PowerPoint (.pptx) Builder
// 16:9 Widescreen Academic Design System + 4 Visual Layouts + Native Speaker Notes
// Opens cleanly in PowerPoint, Keynote, and Google Slides with zero dependencies.
// ---------------------------------------------------------------------------
interface RenderedSlideSpec {
  title: string
  kicker?: string
  bullets: string[]
  speakerNotes: string
  layout: DeliverableSlideLayout
  callout?: string
  rightColumn?: string[]
  tableRows?: string[][]
  leftHeading?: string
  rightHeading?: string
  calloutHeading?: string
  metrics?: DeliverableMetricCard[]
  steps?: DeliverableProcessStep[]
  isCover?: boolean
  isReferences?: boolean
}

function buildThemeXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AutoFill Academic">` +
    `<a:themeElements>` +
    `<a:clrScheme name="Academic Slate">` +
    `<a:dk1><a:srgbClr val="0F172A"/></a:dk1>` +
    `<a:lt1><a:srgbClr val="F8FAFC"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="1E293B"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="E2E8F0"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="2563EB"/></a:accent1>` +
    `<a:accent2><a:srgbClr val="38BDF8"/></a:accent2>` +
    `<a:accent3><a:srgbClr val="0EA5E9"/></a:accent3>` +
    `<a:accent4><a:srgbClr val="334155"/></a:accent4>` +
    `<a:accent5><a:srgbClr val="64748B"/></a:accent5>` +
    `<a:accent6><a:srgbClr val="0F766E"/></a:accent6>` +
    `<a:hlink><a:srgbClr val="2563EB"/></a:hlink>` +
    `<a:folHlink><a:srgbClr val="4F46E5"/></a:folHlink>` +
    `</a:clrScheme>` +
    `<a:fontScheme name="Academic Clean">` +
    `<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>` +
    `<a:fmtScheme name="Academic Clean">` +
    `<a:fillStyleLst>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `</a:fillStyleLst>` +
    `<a:lnStyleLst>` +
    `<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `<a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `</a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `</a:bgFillStyleLst>` +
    `</a:fmtScheme>` +
    `</a:themeElements>` +
    `<a:objectDefaults/>` +
    `<a:extraClrSchemeLst/>` +
    `</a:theme>`
  )
}

function buildRectShapeXml(
  id: number,
  name: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  fillHex: string | null,
  opts?: { borderHex?: string; borderW?: number; round?: boolean }
): string {
  const geom = opts?.round
    ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 4200"/></a:avLst></a:prstGeom>`
    : `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
  const fill = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`
  const ln = opts?.borderHex
    ? `<a:ln w="${opts.borderW ?? 12700}"><a:solidFill><a:srgbClr val="${opts.borderHex}"/></a:solidFill></a:ln>`
    : `<a:ln><a:noFill/></a:ln>`
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>${geom}${fill}${ln}</p:spPr>` +
    `</p:sp>`
  )
}

function buildTextBoxXml(
  id: number,
  name: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  paragraphsXml: string,
  opts?: { anchor?: 't' | 'ctr' | 'b'; lIns?: number; rIns?: number; tIns?: number; bIns?: number }
): string {
  const anchorAttr = opts?.anchor ? ` anchor="${opts.anchor}"` : ''
  const lIns = opts?.lIns ?? 91440
  const rIns = opts?.rIns ?? 91440
  const tIns = opts?.tIns ?? 45720
  const bIns = opts?.bIns ?? 45720
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" rIns="${rIns}" tIns="${tIns}" bIns="${bIns}"${anchorAttr}/><a:lstStyle/>${paragraphsXml}</p:txBody>` +
    `</p:sp>`
  )
}

function buildPlainParaXml(
  text: string,
  opts: {
    sz: number
    colorHex: string
    bold?: boolean
    italic?: boolean
    font?: string
    algn?: 'l' | 'ctr' | 'r'
    spcBef?: number
    spcAft?: number
    linePct?: number
  }
): string {
  const font = opts.font || 'Calibri'
  const algnAttr = opts.algn ? ` algn="${opts.algn}"` : ''
  const spcBef = opts.spcBef ? `<a:spcBef><a:spcPts val="${opts.spcBef}"/></a:spcBef>` : ''
  const spcAft = opts.spcAft ? `<a:spcAft><a:spcPts val="${opts.spcAft}"/></a:spcAft>` : ''
  const lnSpc = opts.linePct ? `<a:lnSpc><a:spcPct val="${opts.linePct}"/></a:lnSpc>` : ''
  const pPr = algnAttr || spcBef || spcAft || lnSpc ? `<a:pPr${algnAttr}>${lnSpc}${spcBef}${spcAft}</a:pPr>` : ''
  // The writer's inline markup becomes run formatting on top of the paragraph's own style
  const runs = pptxRunsXml(parseInlineMarkup(text), { sz: opts.sz, colorHex: opts.colorHex, font, bold: opts.bold, italic: opts.italic })
  return `<a:p>${pPr}${runs}</a:p>`
}

/** The visible text of one line of the writer's text (inline markup read, not shown). */
function visibleText(text: string): string {
  return runsPlainText(parseInlineMarkup(String(text || '')), { links: true })
}

/** A list marker the writer put before a bullet ("- ", "* ", "• "); never the first sign of "**bold**". */
const LEADING_BULLET_MARK = /^(?:[•▪▸]\s*|[-–—*]\s+)/

function buildBulletListXml(
  items: string[],
  opts: {
    sz: number
    colorHex: string
    markerHex: string
    marker?: string
    spcBef?: number
    linePct?: number
  }
): string {
  const marker = opts.marker ?? '▸  '
  const clean = items.map((b) => String(b || '').replace(LEADING_BULLET_MARK, '').trim()).filter(Boolean)
  if (clean.length === 0) {
    return buildPlainParaXml('', { sz: opts.sz, colorHex: opts.colorHex })
  }
  return clean
    .map((item, idx) => {
      const spcBef = idx === 0 ? 0 : (opts.spcBef ?? 1000)
      const lnSpc = `<a:lnSpc><a:spcPct val="${opts.linePct ?? 122000}"/></a:lnSpc>`
      return (
        `<a:p><a:pPr marL="240000" indent="-190000">${lnSpc}${spcBef ? `<a:spcBef><a:spcPts val="${spcBef}"/></a:spcBef>` : ''}</a:pPr>` +
        `<a:r><a:rPr lang="en-US" sz="${opts.sz}" b="1"><a:solidFill><a:srgbClr val="${opts.markerHex}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${xmlEsc(marker)}</a:t></a:r>` +
        pptxRunsXml(parseInlineMarkup(item), { sz: opts.sz, colorHex: opts.colorHex, font: 'Calibri' }) +
        `</a:p>`
      )
    })
    .join('')
}

function pickBulletFontSize(items: string[], compact = false): number {
  const totalChars = items.reduce((sum, s) => sum + s.length, 0)
  if (compact) {
    if (items.length >= 6 || totalChars > 460) return 1300
    if (items.length >= 5 || totalChars > 340) return 1450
    return 1550
  }
  if (items.length >= 6 || totalChars > 560) return 1450
  if (items.length >= 5 || totalChars > 420) return 1600
  return 1750
}

// ── Text fitting: shrink to fit the box instead of chopping the model's words ──────────────────

const EMU_PER_PT = 12700

interface TextFitOptions {
  bold?: boolean
  /** ALL-CAPS text renders ~20% wider. */
  caps?: boolean
  /** Line spacing in 1/1000 % (OOXML spcPct), e.g. 118000 = 118%. */
  linePct?: number
  /** Space before each paragraph after the first, in points. */
  spcBefPts?: number
  /** Left indent eaten by bullet markers, in EMU. */
  indentEmu?: number
}

function wrappedLineCount(text: string, perLine: number): number {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0) return 1
  let lines = 1
  let cur = 0
  for (const w of words) {
    let len = w.length
    if (cur > 0 && cur + 1 + len <= perLine) {
      cur += 1 + len
      continue
    }
    if (cur > 0) lines++
    while (len > perLine) {
      lines++
      len -= perLine
    }
    cur = len
  }
  return lines
}

/**
 * Estimated height (pt) of paragraphs wrapped in a box. Calibri averages ~0.5em per character;
 * the factors below are deliberately a little wide so estimates err toward fitting.
 */
function estimateTextHeightPt(paragraphs: string[], boxCx: number, sz: number, opts: TextFitOptions): number {
  const pt = sz / 100
  const charW = pt * (opts.caps ? 0.64 : opts.bold ? 0.55 : 0.51)
  const usableW = Math.max(1, (boxCx - (opts.indentEmu ?? 0)) / EMU_PER_PT)
  const perLine = Math.max(4, Math.floor(usableW / charW))
  const lineH = pt * 1.2 * ((opts.linePct ?? 100000) / 100000)
  const lines = paragraphs.reduce((n, p) => n + wrappedLineCount(p, perLine), 0)
  return lines * lineH + Math.max(0, paragraphs.length - 1) * (opts.spcBefPts ?? 0)
}

/** Largest font size (hundredths of a pt, stepping down from baseSz to minSz) that fits the box. */
export function fitFontSizeToBox(
  paragraphs: string[],
  boxCx: number,
  boxCy: number,
  baseSz: number,
  minSz: number,
  opts: TextFitOptions = {}
): number {
  const boxH = boxCy / EMU_PER_PT
  for (let sz = baseSz; sz > minSz; sz -= 50) {
    if (estimateTextHeightPt(paragraphs, boxCx, sz, opts) <= boxH) return sz
  }
  return minSz
}

/**
 * Fits one piece of model text into a fixed box: shrink the font first; only if it still can't
 * fit at minSz, end at a word boundary with "…" (never mid-word, never mid-citation silently —
 * the output-integrity check reports any such cut).
 */
export function fitTextToBox(
  text: string,
  boxCx: number,
  boxCy: number,
  baseSz: number,
  minSz: number,
  opts: TextFitOptions = {}
): { text: string; sz: number; cut: boolean } {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  // Measured as the reader sees it; markup is kept when the text fits and dropped when it must be cut
  const visible = visibleText(clean)
  const sz = fitFontSizeToBox([visible], boxCx, boxCy, baseSz, minSz, opts)
  const boxH = boxCy / EMU_PER_PT
  if (estimateTextHeightPt([visible], boxCx, sz, opts) <= boxH) return { text: clean, sz, cut: false }
  const words = visible.split(' ')
  let lo = 1
  let hi = words.length - 1
  let best = 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (estimateTextHeightPt([`${words.slice(0, mid).join(' ')}…`], boxCx, minSz, opts) <= boxH) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return { text: `${words.slice(0, best).join(' ').replace(/[\s,;:(–—-]+$/, '')}…`, sz: minSz, cut: true }
}

/** Shortens a single-line label (file names, footers) at a word boundary, never mid-word. */
export function shortenAtWordBoundary(text: string, maxChars: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  const visible = visibleText(clean)
  if (visible.length <= maxChars) return clean
  const cut = visible.slice(0, maxChars - 1)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > maxChars * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:(–—-]+$/, '')}…`
}

/** Bullet-list font size: the usual density-based size, reduced further if the list would overflow its box. */
function fitBulletFontSize(items: string[], boxCx: number, boxCy: number, compact: boolean, spcBef: number): number {
  const clean = items.map((b) => visibleText(String(b || '').trim())).filter(Boolean)
  const preferred = pickBulletFontSize(clean, compact)
  return fitFontSizeToBox(clean.map((b) => `▸  ${b}`), boxCx, boxCy, preferred, 1000, {
    linePct: 122000,
    spcBefPts: spcBef / 100,
    indentEmu: 240000
  })
}

function buildTableGraphicFrameXml(
  id: number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  rawRows: string[][]
): string {
  const trimmedRows = rawRows
    .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
    .filter((r) => r.some(Boolean))
    .slice(0, 6)
  const colCount = Math.min(5, Math.max(2, ...trimmedRows.map((r) => r.length)))
  const normalizedRows = trimmedRows.map((r) => {
    const out = r.slice(0, colCount)
    while (out.length < colCount) out.push('')
    return out
  })

  const baseColW = Math.floor(cx / colCount)
  const gridCols = Array.from({ length: colCount }, (_, idx) => {
    const w = idx === colCount - 1 ? cx - baseColW * (colCount - 1) : baseColW
    return `<a:gridCol w="${w}"/>`
  }).join('')

  const dataRowCount = Math.max(1, normalizedRows.length - 1)
  const headerH = 520000
  const bodyH = Math.max(420000, Math.min(720000, Math.floor((cy - headerH) / dataRowCount)))
  const cellFontSz = colCount >= 4 || normalizedRows.length >= 5 ? 1200 : 1350

  const borderXml = (hex: string): string =>
    `<a:lnL w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnL>` +
    `<a:lnR w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnR>` +
    `<a:lnT w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnT>` +
    `<a:lnB w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnB>`

  const rowsXml = normalizedRows
    .map((row, rIdx) => {
      const isHeader = rIdx === 0
      const rowH = isHeader ? headerH : bodyH
      const bgHex = isHeader ? '1E293B' : rIdx % 2 === 1 ? 'FFFFFF' : 'F1F5F9'
      const textHex = isHeader ? 'F8FAFC' : '1E293B'
      const bdrHex = isHeader ? '334155' : 'CBD5E1'
      const cells = row
        .map(
          (cell, cIdx) =>
            `<a:tc>` +
            `<a:txBody><a:bodyPr wrap="square"/><a:lstStyle/>` +
            buildPlainParaXml(cell, {
              sz: isHeader ? cellFontSz + 50 : cellFontSz,
              colorHex: textHex,
              bold: isHeader || cIdx === 0,
              linePct: 112000
            }) +
            `</a:txBody>` +
            `<a:tcPr marL="114300" marR="114300" marT="76200" marB="76200" anchor="ctr">` +
            borderXml(bdrHex) +
            `<a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill>` +
            `</a:tcPr>` +
            `</a:tc>`
        )
        .join('')
      return `<a:tr h="${rowH}">${cells}</a:tr>`
    })
    .join('')

  return (
    `<p:graphicFrame>` +
    `<p:nvGraphicFramePr><p:cNvPr id="${id}" name="Comparison Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${headerH + bodyH * dataRowCount}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${rowsXml}</a:tbl>` +
    `</a:graphicData></a:graphic>` +
    `</p:graphicFrame>`
  )
}

function buildCalloutBannerXml(
  nextId: () => number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  label: string,
  text: string,
  tone: 'light' | 'navy'
): string {
  const isNavy = tone === 'navy'
  const cardBg = isNavy ? '0F172A' : 'EFF6FF'
  const cardBorder = isNavy ? '1E293B' : 'BFDBFE'
  const stripeBg = isNavy ? '38BDF8' : '2563EB'
  const labelHex = isNavy ? '38BDF8' : '1D4ED8'
  const bodyHex = isNavy ? 'F8FAFC' : '0F172A'
  const preferredSz = isNavy ? (text.length > 170 ? 1650 : 1850) : text.length > 170 ? 1300 : 1450
  // The label line takes ~15pt of the box; the body gets the rest and shrinks to fit it.
  const bodySz = fitFontSizeToBox([text], cx - 310000, cy - 140000 - 190500, preferredSz, isNavy ? 1200 : 1000, {
    bold: isNavy,
    linePct: 118000
  })

  return (
    buildRectShapeXml(nextId(), 'Callout Card', x, y, cx, cy, cardBg, {
      borderHex: cardBorder,
      borderW: 12700,
      round: true
    }) +
    buildRectShapeXml(nextId(), 'Callout Stripe', x, y, 95000, cy, stripeBg) +
    buildTextBoxXml(
      nextId(),
      'Callout Text',
      x + 210000,
      y + 70000,
      cx - 310000,
      cy - 140000,
      buildPlainParaXml(shortenAtWordBoundary(label.toUpperCase(), 90), {
        sz: 1000,
        colorHex: labelHex,
        bold: true,
        spcAft: 300
      }) +
        buildPlainParaXml(text, {
          sz: bodySz,
          colorHex: bodyHex,
          bold: isNavy,
          linePct: 118000
        }),
      { anchor: 'ctr', lIns: 45720, rIns: 45720, tIns: 22860, bIns: 22860 }
    )
  )
}

/**
 * KPI / Big-Stat Highlight layout: 2-3 elevated white stat cards across the top half
 * (each with a #0284C7 top accent strip, huge bold value, bold label, muted source caption),
 * then a full-width analytical-takeaways card tying the numbers back to the thesis.
 */
function buildMetricsLayoutXml(
  nextId: () => number,
  metrics: DeliverableMetricCard[],
  takeaways: string[],
  leadText = ''
): string {
  const cards = metrics.slice(0, 3)
  const n = Math.max(1, cards.length)
  const zoneX = 685800
  const zoneW = 10820400
  const gap = 260000
  const cardW = Math.round((zoneW - gap * (n - 1)) / n)
  const rowY = 1560000
  const cardH = 1980000
  const shapes: string[] = []

  cards.forEach((card, idx) => {
    const x = zoneX + idx * (cardW + gap)
    const textW = cardW - 240000
    const value = fitTextToBox(String(card.value || ''), textW, 820000, 3400, 2000, { bold: true })
    const label = fitTextToBox(String(card.label || ''), textW, 360000, 1300, 1000, { bold: true, linePct: 108000 })
    const detail = card.detail?.trim() ? fitTextToBox(card.detail, textW, 420000, 1050, 800, { linePct: 106000 }) : null
    shapes.push(
      buildRectShapeXml(nextId(), `KPI Card ${idx + 1}`, x, rowY, cardW, cardH, 'FFFFFF', {
        borderHex: 'CBD5E1',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), `KPI Accent ${idx + 1}`, x, rowY, cardW, 66000, '0284C7'))
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `KPI Value ${idx + 1}`,
        x + 120000,
        rowY + 300000,
        cardW - 240000,
        820000,
        buildPlainParaXml(value.text, {
          sz: value.sz,
          colorHex: '0F172A',
          bold: true,
          algn: 'ctr'
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `KPI Label ${idx + 1}`,
        x + 120000,
        rowY + 1130000,
        cardW - 240000,
        360000,
        buildPlainParaXml(label.text, {
          sz: label.sz,
          colorHex: '1E293B',
          bold: true,
          algn: 'ctr',
          linePct: 108000
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (detail) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          `KPI Detail ${idx + 1}`,
          x + 120000,
          rowY + 1500000,
          cardW - 240000,
          420000,
          buildPlainParaXml(detail.text, {
            sz: detail.sz,
            colorHex: '64748B',
            algn: 'ctr',
            linePct: 106000
          }),
          { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
  })

  // Full-width analytical takeaways card tying the data back to the thesis
  const takeawayY = 3760000
  const takeawayH = 2360000
  shapes.push(
    buildRectShapeXml(nextId(), 'Takeaways Card', zoneX, takeawayY, zoneW, takeawayH, 'F1F5F9', {
      borderHex: 'E2E8F0',
      borderW: 12700,
      round: true
    })
  )
  shapes.push(buildRectShapeXml(nextId(), 'Takeaways Accent', zoneX, takeawayY, 95000, takeawayH, '1E293B'))
  const takeawayItems = takeaways.map((t) => t.trim()).filter(Boolean)
  const lead = leadText.trim()
  // A callout on a metrics slide leads the takeaways card ("Heading: callout") — it used to be
  // silently dropped (caught live by the output-integrity check, 2026-12-10).
  const bodyCx = zoneW - 560000
  const bodyCy = takeawayH - 460000
  const takeawaySz = lead
    ? fitFontSizeToBox([lead, ...takeawayItems.map((b) => `▸  ${b}`)], bodyCx, bodyCy, 1300, 950, {
        linePct: 112000,
        spcBefPts: 6,
        indentEmu: 240000
      })
    : fitBulletFontSize(takeawayItems, bodyCx, bodyCy, true, 1100)
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Takeaways Body',
      zoneX + 300000,
      takeawayY + 230000,
      bodyCx,
      bodyCy,
      (lead ? buildPlainParaXml(lead, { sz: takeawaySz, colorHex: '0F172A', bold: true, linePct: 112000 }) : '') +
        (takeawayItems.length > 0 || !lead
          ? buildBulletListXml(takeawayItems.length > 0 ? takeawayItems : [''], {
              sz: takeawaySz,
              colorHex: '1E293B',
              markerHex: '0284C7',
              spcBef: lead ? 600 : 1100
            })
          : ''),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
  return shapes.join('')
}

/**
 * Numbered horizontal step/flow layout: 3-4 step cards side-by-side with bold number badges,
 * sky top stripes, chevron connectors between cards, and an optional synthesis strip at the bottom.
 */
/**
 * A light strip holding a slide's lead sentence (callout) and its bullet points, fitted to the box.
 * Layouts whose main area is a table or step cards use it so the model's bullets are never dropped.
 */
/** A points strip's bold lead line: "Heading: callout" so neither is lost. */
function leadWithHeading(callout?: string, heading?: string): string {
  const c = (callout || '').trim()
  const h = (heading || '').trim()
  return c ? (h ? `${h}: ${c}` : c) : ''
}

function buildPointsStripXml(
  nextId: () => number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  leadText: string,
  bullets: string[]
): string {
  const boxCx = cx - 420000
  const boxCy = cy - 160000
  const sz = fitFontSizeToBox(
    [...(leadText ? [leadText] : []), ...bullets.map((b) => `▸  ${b}`)],
    boxCx,
    boxCy,
    1300,
    950,
    { linePct: 112000, spcBefPts: 3, indentEmu: 240000 }
  )
  return (
    buildRectShapeXml(nextId(), 'Points Card', x, y, cx, cy, 'EFF6FF', { borderHex: 'BFDBFE', borderW: 12700, round: true }) +
    buildRectShapeXml(nextId(), 'Points Stripe', x, y, 95000, cy, '2563EB') +
    buildTextBoxXml(
      nextId(),
      'Points',
      x + 300000,
      y + 80000,
      boxCx,
      boxCy,
      (leadText ? buildPlainParaXml(leadText, { sz, colorHex: '0F172A', bold: true, linePct: 112000 }) : '') +
        (bullets.length > 0
          ? buildBulletListXml(bullets, { sz, colorHex: '1E293B', markerHex: '2563EB', spcBef: 300, linePct: 112000 })
          : ''),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
}

function buildProcessLayoutXml(
  nextId: () => number,
  steps: DeliverableProcessStep[],
  synthesis?: string,
  bullets: string[] = [],
  synthesisHeading?: string
): string {
  const cards = steps.slice(0, 4)
  const n = Math.max(1, cards.length)
  const zoneX = 685800
  const zoneW = 10820400
  const gap = 300000
  const cardW = Math.round((zoneW - gap * (n - 1)) / n)
  const points = bullets.map((b) => b.trim()).filter(Boolean)
  const hasSynthesis = Boolean(synthesis?.trim()) || points.length > 0
  const cardsY = 1620000
  const cardsH = hasSynthesis ? 3340000 : 4420000
  const shapes: string[] = []

  cards.forEach((step, idx) => {
    const x = zoneX + idx * (cardW + gap)
    const stepTitle = fitTextToBox(String(step.stepTitle || ''), cardW - 240000, 640000, 1400, 1050, { bold: true, linePct: 108000 })
    const stepDetail = fitTextToBox(String(step.detail || ''), cardW - 300000, cardsH - 1760000, 1150, 850, { linePct: 118000 })
    shapes.push(
      buildRectShapeXml(nextId(), `Step Card ${idx + 1}`, x, cardsY, cardW, cardsH, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), `Step Stripe ${idx + 1}`, x, cardsY, cardW, 60000, '38BDF8'))
    const badgeW = 560000
    const badgeX = x + Math.round((cardW - badgeW) / 2)
    const badgeY = cardsY + 230000
    shapes.push(
      buildRectShapeXml(nextId(), `Step Badge ${idx + 1}`, badgeX, badgeY, badgeW, badgeW, '0F172A', {
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Number ${idx + 1}`,
        badgeX,
        badgeY,
        badgeW,
        badgeW,
        buildPlainParaXml(String(idx + 1).padStart(2, '0'), {
          sz: 1800,
          colorHex: 'FFFFFF',
          bold: true,
          algn: 'ctr'
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Title ${idx + 1}`,
        x + 120000,
        cardsY + 920000,
        cardW - 240000,
        640000,
        buildPlainParaXml(stepTitle.text, {
          sz: stepTitle.sz,
          colorHex: '0F172A',
          bold: true,
          algn: 'ctr',
          linePct: 108000
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Detail ${idx + 1}`,
        x + 150000,
        cardsY + 1600000,
        cardW - 300000,
        cardsH - 1760000,
        buildPlainParaXml(stepDetail.text, {
          sz: stepDetail.sz,
          colorHex: '475569',
          algn: 'ctr',
          linePct: 118000
        }),
        { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (idx < n - 1) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          `Step Chevron ${idx + 1}`,
          x + cardW,
          cardsY + Math.round(cardsH / 2) - 320000,
          gap,
          640000,
          buildPlainParaXml('›', { sz: 2800, colorHex: '94A3B8', bold: true, algn: 'ctr' }),
          { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
  })

  if (points.length > 0) {
    // The model's bullets for a process slide sit with the synthesis (previously dropped —
    // caught by the output-integrity check on a live run)
    shapes.push(buildPointsStripXml(nextId, zoneX, 5160000, zoneW, 1000000, leadWithHeading(synthesis, synthesisHeading), points))
  } else if (hasSynthesis && synthesis) {
    shapes.push(
      buildCalloutBannerXml(nextId, zoneX, 5160000, zoneW, 940000, synthesisHeading?.trim() || 'Synthesis', synthesis.trim(), 'light')
    )
  }
  return shapes.join('')
}

function buildNotesSlideXml(notesText: string): string {
  const paragraphs = notesText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  // The writer's markup as paragraphs and runs; text that cannot be carried faithfully goes in as it is
  const blocks = parseMarkup(notesText)
  const parasXml =
    blocks && blocks.length > 0
      ? pptxNotesParasXml(blocks, { sz: 1200 })
      : paragraphs.length > 0
        ? paragraphs
            .map(
              (p) =>
                `<a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${xmlEsc(p)}</a:t></a:r></a:p>`
            )
            .join('')
        : `<a:p><a:endParaRPr lang="en-US"/></a:p>`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="1143000" y="685800"/><a:ext cx="4572000" cy="2571750"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:sp>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="685800" y="3657600"/><a:ext cx="5486400" cy="4800600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${parasXml}</p:txBody>` +
    `</p:sp>` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:notes>`
  )
}

function buildContentSlideXml(
  s: RenderedSlideSpec,
  slideIndex: number,
  totalSlides: number,
  deckTitle: string
): string {
  let idSeq = 2
  const nextId = (): number => idSeq++
  const shapes: string[] = []

  // Top slim navy accent bar + sky highlight bar
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Bar', 0, 0, 12192000, 115000, '1E293B'))
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Highlight', 0, 0, 2900000, 115000, '38BDF8'))

  // Uppercase category kicker
  const kickerLabel = (
    s.kicker ||
    (s.isReferences ? 'BIBLIOGRAPHY & SOURCES' : `SECTION ${String(slideIndex).padStart(2, '0')}`)
  ).toUpperCase()
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Kicker',
      685800,
      235000,
      10820400,
      280000,
      buildPlainParaXml(fitTextToBox(kickerLabel, 10820400, 280000, 1050, 800, { caps: true }).text, {
        sz: fitTextToBox(kickerLabel, 10820400, 280000, 1050, 800, { caps: true }).sz,
        colorHex: '2563EB',
        bold: true
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Bold dark slate slide title
  const titleSz = fitFontSizeToBox([s.title], 10820400, 740000, s.title.length > 56 ? 2300 : 2650, 1700, {
    bold: true,
    linePct: 110000
  })
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Title',
      685800,
      515000,
      10820400,
      740000,
      buildPlainParaXml(s.title, { sz: titleSz, colorHex: '0F172A', bold: true, linePct: 110000 }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Subtle divider line
  shapes.push(buildRectShapeXml(nextId(), 'Header Divider', 685800, 1320000, 10820400, 16000, 'CBD5E1'))

  // Determine effective layout safely
  const hasValidTable =
    Array.isArray(s.tableRows) &&
    s.tableRows.length >= 2 &&
    s.tableRows.some((r) => Array.isArray(r) && r.filter(Boolean).length >= 2)
  const hasValidMetrics =
    Array.isArray(s.metrics) &&
    s.metrics.some((m) => m && String(m.value || '').trim() && String(m.label || '').trim())
  const hasValidSteps =
    Array.isArray(s.steps) &&
    s.steps.filter((st) => st && String(st.stepTitle || '').trim()).length >= 2
  let effectiveLayout: DeliverableSlideLayout = s.layout
  if (effectiveLayout === 'table' && !hasValidTable) effectiveLayout = 'bullets'
  if (effectiveLayout === 'metrics' && !hasValidMetrics) effectiveLayout = 'bullets'
  if (effectiveLayout === 'process' && !hasValidSteps) effectiveLayout = 'bullets'
  // A plain slide the model gave a second column (and column headings) is a two-column slide: the
  // bullets/callout renderers have nowhere to put them, so they'd be silently dropped (live D1 re-run).
  const rightItemCount = (s.rightColumn || []).filter((x) => x && x.trim()).length
  if ((effectiveLayout === 'bullets' || effectiveLayout === 'callout') && rightItemCount >= 1) effectiveLayout = 'two-column'

  if (s.isReferences) {
    shapes.push(
      buildRectShapeXml(nextId(), 'References Card', 685800, 1520000, 10820400, 4640000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    const refSz = fitFontSizeToBox(s.bullets, 10420000, 4300000, s.bullets.length >= 7 ? 1200 : 1350, 900, {
      linePct: 118000,
      spcBefPts: 8
    })
    const refParas = s.bullets
      .map((cite, idx) =>
        buildPlainParaXml(cite, {
          sz: refSz,
          colorHex: '334155',
          spcBef: idx === 0 ? 0 : 800,
          linePct: 118000
        })
      )
      .join('')
    shapes.push(
      buildTextBoxXml(nextId(), 'References List', 880000, 1690000, 10420000, 4300000, refParas)
    )
  } else if (effectiveLayout === 'table' && s.tableRows) {
    const hasCallout = Boolean(s.callout?.trim())
    const tableBullets = s.bullets.map((b) => b.trim()).filter(Boolean)
    if (tableBullets.length > 0) {
      // The model's summary points for the table get a fitted strip under it (previously they
      // were silently left off table slides — caught by the output-integrity check).
      const stripCy = 1380000
      const stripY = 6180000 - stripCy
      const tableCy = stripY - 160000 - 1540000
      shapes.push(buildTableGraphicFrameXml(nextId(), 685800, 1540000, 10820400, tableCy, s.tableRows))
      shapes.push(
        buildPointsStripXml(nextId, 685800, stripY, 10820400, stripCy, hasCallout ? leadWithHeading(s.callout, s.calloutHeading) : '', tableBullets)
      )
    } else {
      const tableCy = hasCallout ? 3440000 : 4580000
      shapes.push(buildTableGraphicFrameXml(nextId(), 685800, 1540000, 10820400, tableCy, s.tableRows))
      if (hasCallout && s.callout) {
        shapes.push(
          buildCalloutBannerXml(
            nextId,
            685800,
            5140000,
            10820400,
            1020000,
            s.calloutHeading?.trim() || 'Key Takeaway',
            s.callout.trim(),
            'light'
          )
        )
      }
    }
  } else if (effectiveLayout === 'two-column') {
    const explicitRight = (s.rightColumn || []).map((x) => x.trim()).filter(Boolean)
    const leftItems =
      explicitRight.length > 0
        ? s.bullets
        : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const rightItems =
      explicitRight.length > 0
        ? explicitRight
        : s.bullets.slice(Math.ceil(s.bullets.length / 2))

    // Dynamic, slide-specific column headings (NEVER hardcoded template labels).
    // When omitted, render no boilerplate header and give the bullets the full card height.
    const leftLabel = s.leftHeading?.trim()
    const rightLabel = s.rightHeading?.trim()
    // A callout (e.g. a required mission statement) gets its own banner under the columns when the
    // right column already holds the model's own points — previously it was silently dropped.
    const twoColCallout = explicitRight.length > 0 && s.callout?.trim() ? s.callout.trim() : ''
    const bannerSpace = twoColCallout ? 1160000 : 0
    const cardCy = 4640000 - bannerSpace
    const leftBulletsY = leftLabel ? 2030000 : 1760000
    const leftBulletsCy = (leftLabel ? 3960000 : 4230000) - bannerSpace
    const rightBulletsY = rightLabel ? 2030000 : 1760000
    const rightBulletsCy = (rightLabel ? 3960000 : 4230000) - bannerSpace

    // Left white card
    shapes.push(
      buildRectShapeXml(nextId(), 'Left Column Card', 685800, 1520000, 5240000, cardCy, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    if (leftLabel) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          'Left Column Header',
          880000,
          1690000,
          4850000,
          300000,
          buildPlainParaXml(fitTextToBox(leftLabel.toUpperCase(), 4850000, 300000, 1050, 800, { caps: true }).text, {
            sz: fitTextToBox(leftLabel.toUpperCase(), 4850000, 300000, 1050, 800, { caps: true }).sz,
            colorHex: '475569',
            bold: true
          }),
          { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Left Column Bullets',
        880000,
        leftBulletsY,
        4850000,
        leftBulletsCy,
        buildBulletListXml(leftItems, {
          sz: fitBulletFontSize(leftItems, 4850000, leftBulletsCy, true, 1100),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )

    // Right accented card (#EFF6FF with #3B82F6 left stripe)
    shapes.push(
      buildRectShapeXml(nextId(), 'Right Column Card', 6266000, 1520000, 5240200, cardCy, 'EFF6FF', {
        borderHex: 'BFDBFE',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), 'Right Accent Stripe', 6266000, 1520000, 92000, cardCy, '3B82F6'))
    if (rightLabel) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          'Right Column Header',
          6520000,
          1690000,
          4780000,
          300000,
          buildPlainParaXml(fitTextToBox(rightLabel.toUpperCase(), 4780000, 300000, 1050, 800, { caps: true }).text, {
            sz: fitTextToBox(rightLabel.toUpperCase(), 4780000, 300000, 1050, 800, { caps: true }).sz,
            colorHex: '1D4ED8',
            bold: true
          }),
          { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
    const rightBodyItems = rightItems.length > 0 ? rightItems : s.callout ? [s.callout] : []
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Right Column Bullets',
        6520000,
        rightBulletsY,
        4780000,
        rightBulletsCy,
        buildBulletListXml(rightBodyItems, {
          sz: fitBulletFontSize(rightBodyItems, 4780000, rightBulletsCy, true, 1100),
          colorHex: '1E293B',
          markerHex: '1D4ED8',
          marker: '▪  ',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (twoColCallout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          1520000 + cardCy + 140000,
          10820400,
          1020000,
          s.calloutHeading?.trim() || 'Key Takeaway',
          twoColCallout,
          'light'
        )
      )
    }
  } else if (effectiveLayout === 'metrics') {
    shapes.push(buildMetricsLayoutXml(nextId, s.metrics || [], s.bullets, leadWithHeading(s.callout, s.calloutHeading)))
  } else if (effectiveLayout === 'process') {
    shapes.push(buildProcessLayoutXml(nextId, s.steps || [], s.callout, s.bullets, s.calloutHeading))
  } else if (effectiveLayout === 'callout') {
    const heroText = (s.callout || s.bullets[0] || s.title).trim()
    const supportingBullets = s.callout ? s.bullets : s.bullets.slice(1)
    const calloutLabel = s.calloutHeading?.trim() || s.kicker?.trim() || 'Key Argument'
    shapes.push(
      buildCalloutBannerXml(
        nextId,
        685800,
        1520000,
        10820400,
        1620000,
        calloutLabel,
        heroText,
        'navy'
      )
    )
    shapes.push(
      buildRectShapeXml(nextId(), 'Supporting Card', 685800, 3320000, 10820400, 2840000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Supporting Points',
        900000,
        3490000,
        10390000,
        2500000,
        buildBulletListXml(supportingBullets.length > 0 ? supportingBullets : s.bullets, {
          sz: fitBulletFontSize(supportingBullets.length > 0 ? supportingBullets : s.bullets, 10390000, 2500000, true, 900),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 900
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
  } else {
    // Default 'bullets' layout (+ optional bottom takeaway pill)
    const hasCallout = Boolean(s.callout?.trim())
    const cardCy = hasCallout ? 3440000 : 4640000
    shapes.push(
      buildRectShapeXml(nextId(), 'Bullets Card', 685800, 1520000, 10820400, cardCy, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Bullets Body',
        900000,
        1710000,
        10390000,
        cardCy - 360000,
        buildBulletListXml(s.bullets, {
          sz: fitBulletFontSize(s.bullets, 10390000, cardCy - 360000, hasCallout, hasCallout ? 900 : 1200),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: hasCallout ? 900 : 1200
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (hasCallout && s.callout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          5140000,
          10820400,
          1020000,
          s.calloutHeading?.trim() || 'Key Takeaway',
          s.callout.trim(),
          'light'
        )
      )
    }
  }

  // Subtle footer with deck title + slide number (N / Total)
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Footer Title',
      685800,
      6350000,
      9100000,
      320000,
      buildPlainParaXml(shortenAtWordBoundary(deckTitle, 110), { sz: 950, colorHex: '64748B' }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Slide Number',
      9900000,
      6350000,
      1606200,
      320000,
      buildPlainParaXml(`${slideIndex + 1} / ${totalSlides}`, {
        sz: 950,
        colorHex: '475569',
        bold: true,
        algn: 'r'
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    shapes.join('') +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}

function buildCoverSlideXml(bp: DeliverableBlueprint, totalSlides: number): string {
  const dateLabel = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  // Auto-scale the title across four tiers so even long titles never overflow the canvas.
  const titleLen = bp.title.length
  const tierSz = titleLen > 96 ? 2500 : titleLen > 64 ? 3000 : titleLen > 44 ? 3500 : 3900
  const titleSz = fitFontSizeToBox([bp.title], 7900000, 1980000, tierSz, 2000, { bold: true, linePct: 110000 })
  const subtitleText = bp.subtitle || 'Prepared Assignment Presentation'
  const subtitleSz = fitFontSizeToBox([subtitleText], 7700000, 1180000, 1950, 1200, { linePct: 125000 })
  // The subtitle already has its own line above; the footer carries only length and date.
  const metaText = `${totalSlides} Slides  ·  ${dateLabel}`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    // Right decorative tonal panel (#1E293B) layered behind the content
    buildRectShapeXml(2, 'Right Panel', 9120000, 0, 3072000, 6858000, '1E293B') +
    // Subtle dark footer strip
    buildRectShapeXml(3, 'Footer Strip', 0, 5860000, 12192000, 998000, '1E293B') +
    // Left teal/sky vertical accent bar (#38BDF8)
    buildRectShapeXml(4, 'Left Accent Bar', 0, 0, 240000, 6858000, '38BDF8') +
    // Short horizontal accent rule above title (#0EA5E9)
    buildRectShapeXml(5, 'Accent Rule', 880000, 1560000, 1280000, 52000, '0EA5E9') +
    // Uppercase cover kicker
    buildTextBoxXml(
      6,
      'Cover Kicker',
      880000,
      1150000,
      7900000,
      320000,
      buildPlainParaXml('ACADEMIC PRESENTATION', { sz: 1200, colorHex: '38BDF8', bold: true }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Large bold white title
    buildTextBoxXml(
      7,
      'Cover Title',
      880000,
      1800000,
      7900000,
      1980000,
      buildPlainParaXml(bp.title, { sz: titleSz, colorHex: 'F8FAFC', bold: true, linePct: 110000 }),
      { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Subtitle
    buildTextBoxXml(
      8,
      'Cover Subtitle',
      880000,
      3900000,
      7700000,
      1180000,
      buildPlainParaXml(subtitleText, {
        sz: subtitleSz,
        colorHex: 'CBD5E1',
        linePct: 125000
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Course / date metadata footer
    buildTextBoxXml(
      9,
      'Cover Metadata',
      880000,
      6120000,
      10400000,
      420000,
      buildPlainParaXml(metaText, { sz: 1150, colorHex: '94A3B8' }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}

export function buildPptxBuffer(bp: DeliverableBlueprint): Buffer {
  const allSlides: RenderedSlideSpec[] = [
    {
      title: bp.title,
      bullets: [bp.subtitle || 'Prepared Assignment Presentation'],
      speakerNotes: `Welcome everyone. Today I am presenting "${bp.title}"${bp.subtitle ? ` — ${bp.subtitle}` : ''}. Let's walk through the core thesis, evidence, and key takeaways.`,
      layout: 'bullets',
      isCover: true
    },
    ...bp.slides.map((s) => ({
      title: s.heading,
      kicker: s.kicker,
      bullets: s.bullets,
      speakerNotes: s.speakerNotes || '',
      layout: s.layout || 'bullets',
      callout: s.callout,
      rightColumn: s.rightColumn,
      tableRows: s.tableRows,
      leftHeading: s.leftHeading,
      rightHeading: s.rightHeading,
      calloutHeading: s.calloutHeading,
      metrics: s.metrics,
      steps: s.steps
    }))
  ]
  if (bp.citations.length > 0) {
    allSlides.push({
      title: 'References',
      kicker: 'BIBLIOGRAPHY & SOURCES',
      bullets: bp.citations,
      speakerNotes: 'Here are the primary academic and course references supporting this presentation. Thank you for listening, and I welcome any questions.',
      layout: 'bullets',
      isReferences: true
    })
  }

  const entries: Array<{ name: string; content: string }> = []

  const contentTypesSlides = allSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('')

  const contentTypesNotes = allSlides
    .map((s, i) =>
      s.speakerNotes.trim()
        ? `<Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        : ''
    )
    .join('')

  entries.push({
    name: '[Content_Types].xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
      `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
      `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>` +
      `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      contentTypesSlides +
      contentTypesNotes +
      `</Types>`
  })

  entries.push({
    name: '_rels/.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
      `</Relationships>`
  })

  const sldIdLst = allSlides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`)
    .join('')
  entries.push({
    name: 'ppt/presentation.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
      `<p:sldIdLst>${sldIdLst}</p:sldIdLst>` +
      `<p:sldSz cx="12192000" cy="6858000"/>` +
      `<p:notesSz cx="6858000" cy="9144000"/>` +
      `</p:presentation>`
  })

  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>`,
    ...allSlides.map(
      (_, i) =>
        `<Relationship Id="rId${i + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
  ].join('')
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`
  })

  entries.push({
    name: 'ppt/theme/theme1.xml',
    content: buildThemeXml()
  })

  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
      `</p:sldMaster>`
  })

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
      `</p:sldLayout>`
  })

  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/notesMasters/notesMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `</p:notesMaster>`
  })

  entries.push({
    name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  for (let i = 0; i < allSlides.length; i++) {
    const s = allSlides[i]
    const slideNum = i + 1
    const hasNotes = Boolean(s.speakerNotes.trim())

    entries.push({
      name: `ppt/slides/slide${slideNum}.xml`,
      content: s.isCover
        ? buildCoverSlideXml(bp, allSlides.length)
        : buildContentSlideXml(s, i, allSlides.length, bp.title)
    })

    entries.push({
      name: `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
        (hasNotes
          ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`
          : '') +
        `</Relationships>`
    })

    if (hasNotes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${slideNum}.xml`,
        content: buildNotesSlideXml(s.speakerNotes.trim())
      })
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        content:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>` +
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>` +
          `</Relationships>`
      })
    }
  }

  return createZipBuffer(entries)
}

// ---------------------------------------------------------------------------
// Publication-Grade OOXML Word Document (.docx) Builder
// Academic Typography: 1-in margins, Georgia/Calibri, 1.35x line spacing,
// Navy Bottom-Bordered Title Header, Bold Heading 1, Hanging-Indent References
// ---------------------------------------------------------------------------
/**
 * What the Word builder writes for each kind of paragraph: today's typography, or a stated format's
 * layout field by field (portal/deliver/stated-format.ts `docxLayoutFor`). With nothing stated every
 * string below is exactly today's, so the file is too.
 */
interface DocxTheme {
  layout: DocxLayout
  /** Type face of a run whose face today is `todays`. */
  face: (todays: string) => string
  /** Size (half-points) of a run whose size today is `todays`. */
  size: (todays: number) => number
  /** `<w:spacing …/>` of a paragraph whose spacing today is before/after/line (`before` null = not written). */
  spacing: (before: number | null, after: number, line: number) => string
  fonts: (todays: string) => string
}

function docxTheme(bp: Pick<DeliverableBlueprint, 'statedFormat' | 'kind'>): DocxTheme {
  // The layout of a stated format applies to the work the student hands in, not to a recording's
  // talking points or a study guide
  const applies = bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project'
  const layout = applies ? docxLayoutFor(bp.statedFormat) : docxLayoutFor(null)
  const face = (todays: string): string => layout.font ?? todays
  return {
    layout,
    face,
    size: (todays) => layout.sz ?? todays,
    spacing: (before, after, line) =>
      layout.line !== null
        ? `<w:spacing w:before="0" w:after="0" w:line="${layout.line}" w:lineRule="auto"/>`
        : before === null
          ? `<w:spacing w:after="${after}" w:line="${line}" w:lineRule="auto"/>`
          : `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>`,
    fonts: (todays) => {
      const f = face(todays)
      return `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}"/>`
    }
  }
}

function buildDocxStylesXml(t: DocxTheme = docxTheme({ kind: 'paper' })): string {
  const sz = (todays: number): string => `<w:sz w:val="${t.size(todays)}"/><w:szCs w:val="${t.size(todays)}"/>`
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults>` +
    `<w:rPrDefault><w:rPr>` +
    t.fonts('Georgia') +
    `<w:color w:val="1E293B"/>` +
    sz(22) +
    `</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr>${t.spacing(null, 160, 320)}</w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:pPr>${t.spacing(null, 160, 320)}</w:pPr>` +
    `<w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(22)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title">` +
    `<w:name w:val="Title"/>` +
    `<w:pPr>${t.spacing(0, 80, 264)}</w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(40)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle">` +
    `<w:name w:val="Subtitle"/>` +
    `<w:pPr>${t.spacing(0, 240, 276)}<w:pBdr><w:bottom w:val="single" w:sz="18" w:space="8" w:color="1E293B"/></w:pBdr></w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:i/><w:color w:val="475569"/>${sz(24)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1">` +
    `<w:name w:val="heading 1"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/>${t.spacing(320, 120, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2">` +
    `<w:name w:val="heading 2"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/>${t.spacing(200, 100, 276)}</w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(24)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Reference">` +
    `<w:name w:val="Reference"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:pPr>${t.spacing(0, 120, 300)}<w:ind w:left="720" w:hanging="720"/></w:pPr>` +
    `<w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(21)}</w:rPr>` +
    `</w:style>` +
    `</w:styles>`
  )
}

/** First-line indent of a prose paragraph when a line spacing is stated (academic convention: ½ in). */
const STATED_FIRST_LINE_INDENT = 720

/** The blueprint carrying a stated format; unchanged (no field added) when nothing is stated. */
export function withStatedFormat(bp: DeliverableBlueprint, f: StatedFormat | null | undefined): DeliverableBlueprint {
  return f && !isNothingStated(f) ? { ...bp, statedFormat: f } : bp
}

export function buildDocxBuffer(bp: DeliverableBlueprint): Buffer {
  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  })
  const subtitleLine = [bp.subtitle?.trim(), dateLabel].filter(Boolean).join('  ·  ')
  const ctx = newDocxContext()
  const t = docxTheme(bp)
  const L = t.layout
  const sz = (todays: number): string => `<w:sz w:val="${t.size(todays)}"/><w:szCs w:val="${t.size(todays)}"/>`
  const bodyStyle: DocxBodyStyle = {
    body: { font: t.face('Georgia'), colorHex: '1E293B', sz: t.size(22) },
    heading: { font: t.face('Calibri'), colorHex: '0F172A', sz: t.size(24), bold: true },
    spacing: t.spacing(0, 160, 320),
    // A stated line spacing reaches lists and headings inside the text too
    ...(L.line !== null
      ? { itemSpacing: t.spacing(0, 80, 320), headingSpacing: t.spacing(200, 100, 276), firstLineIndent: STATED_FIRST_LINE_INDENT }
      : {})
  }
  // A title page: the title block centred on a page of its own
  const center = L.titlePage ? '<w:jc w:val="center"/>' : ''
  const titleSpacing = L.titlePage ? `<w:spacing w:before="2880" w:after="0"${L.line !== null ? ` w:line="${L.line}"` : ' w:line="264"'} w:lineRule="auto"/>` : t.spacing(0, 60, 264)

  const paras: string[] = [
    // Title header block with navy bottom rule
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Title"/>${titleSpacing}${center}</w:pPr>` +
      `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(40)}</w:rPr><w:t>${xmlEsc(visibleText(bp.title))}</w:t></w:r>` +
      `</w:p>`,
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Subtitle"/>${t.spacing(0, 280, 276)}<w:pBdr><w:bottom w:val="single" w:sz="18" w:space="10" w:color="1E293B"/></w:pBdr>${center}</w:pPr>` +
      `<w:r><w:rPr>${t.fonts('Calibri')}<w:i/><w:color w:val="475569"/>${sz(22)}</w:rPr><w:t>${xmlEsc(visibleText(subtitleLine))}</w:t></w:r>` +
      `</w:p>`,
    L.titlePage ? `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` : ''
  ]

  // A recording's sheet lists each segment's talking points first (the script file holds the spoken
  // words), then any written sections: nothing the writer produced is left out of both files.
  const talkingPoints: DeliverableSectionSpec[] =
    bp.kind === 'video-script' && bp.sections.length > 0
      ? bp.slides
          .filter((s) => s.bullets.length > 0)
          .map((s) => ({ heading: s.heading, paragraphs: s.bullets.map((b) => `• ${b}`) }))
      : []
  const effectiveSections: DeliverableSectionSpec[] =
    bp.sections.length > 0
      ? [...talkingPoints, ...bp.sections]
      : bp.slides.map((s) => ({
          heading: s.heading,
          paragraphs: [
            ...(s.bullets.length > 0 ? s.bullets.map((b) => `• ${b}`) : []),
            ...(s.speakerNotes ? [s.speakerNotes] : [])
          ]
        }))

  for (const sec of effectiveSections) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/>${t.spacing(320, 120, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr><w:t>${xmlEsc(visibleText(sec.heading))}</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawP of sec.paragraphs) {
      const text = String(rawP || '').trim()
      if (!text) continue
      // The app's own bullet sign (talking points): one hanging paragraph, inline markup as runs
      const ownBullet = /^[•▪▸]\s+/.exec(text)
      if (ownBullet) {
        paras.push(
          `<w:p>` +
            `<w:pPr><w:pStyle w:val="Normal"/>${bodyStyle.spacing}<w:ind w:left="480" w:hanging="240"/></w:pPr>` +
            docxRunsXml([{ text: '•  ' }, ...parseInlineMarkup(text.slice(ownBullet[0].length))], ctx, bodyStyle.body) +
            `</w:p>`
        )
        continue
      }
      // The writer's markup as Word paragraphs, lists, tables and runs
      const blocks = parseMarkup(text)
      if (blocks && blocks.length > 0) {
        paras.push(docxBlocksXml(blocks, ctx, bodyStyle))
        continue
      }
      // Text that cannot be carried faithfully goes in as it is
      const isBullet = /^-\s+/.test(text)
      const indXml = isBullet ? `<w:ind w:left="480" w:hanging="240"/>` : L.line !== null ? `<w:ind w:firstLine="${STATED_FIRST_LINE_INDENT}"/>` : ''
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Normal"/>${t.spacing(0, 160, 320)}${indXml}</w:pPr>` +
          `<w:r><w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(22)}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>` +
          `</w:p>`
      )
    }
  }

  if (bp.citations.length > 0) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/>${t.spacing(360, 140, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr><w:t>References</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawCite of bp.citations) {
      const cite = String(rawCite || '').replace(/^[•▪▸\-]\s*/, '').trim()
      if (!cite) continue
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Reference"/>${t.spacing(0, 120, 300)}<w:ind w:left="720" w:hanging="720"/></w:pPr>` +
          docxRunsXml(parseInlineMarkup(cite), ctx, { font: t.face('Georgia'), colorHex: '1E293B', sz: t.size(21) }) +
          `</w:p>`
      )
    }
  }

  const m = L.marginTwips
  const sectPr =
    `<w:sectPr>` +
    `<w:pgSz w:w="12240" w:h="15840"/>` +
    `<w:pgMar w:top="${m}" w:right="${m}" w:bottom="${m}" w:left="${m}" w:header="720" w:footer="720" w:gutter="0"/>` +
    `</w:sectPr>`

  return createZipBuffer([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        (ctx.usesLists ? `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` : '') +
        `</Types>`
    },
    {
      name: '_rels/.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `</Relationships>`
    },
    {
      name: 'word/_rels/document.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        (ctx.usesLists ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` : '') +
        docxLinkRelsXml(ctx) +
        `</Relationships>`
    },
    {
      name: 'word/styles.xml',
      content: buildDocxStylesXml(t)
    },
    ...(ctx.usesLists ? [{ name: 'word/numbering.xml', content: docxNumberingXml(ctx) }] : []),
    {
      name: 'word/document.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<w:body>${paras.filter(Boolean).join('')}${sectPr}</w:body></w:document>`
    }
  ])
}

export function buildSpeakerScriptMarkdown(bp: DeliverableBlueprint): string {
  const isVideo = bp.kind === 'video-script'
  const isStudyGuide = bp.kind === 'study-guide'
  const headerSuffix = isStudyGuide
    ? 'Quick-Review Study Cues'
    : 'Teleprompter Speaker Script'
  const cuePrefix = isStudyGuide ? 'Part' : isVideo ? 'Segment' : 'Slide'

  const spokenWords = bp.slides.reduce(
    (sum, s) => sum + countWords(s.speakerNotes || s.bullets.join(' ')),
    0
  )
  const estMinutes = spokenWords >= 60 ? Math.max(1, Math.round(spokenWords / 135)) : 0

  const lines: string[] = [
    `# ${bp.title} — ${headerSuffix}`,
    bp.subtitle ? `_${bp.subtitle}_` : '',
    !isStudyGuide && estMinutes > 0
      ? `**Estimated Delivery:** ~${estMinutes} min (${spokenWords} spoken words at ~135 WPM)`
      : '',
    '',
    '## Remaining Manual Steps Before Submission',
    ...bp.humanStepsRemaining.map((s, idx) => `${idx + 1}. ${s}`),
    '',
    '---',
    ''
  ]
  if (bp.slides.length > 0) {
    bp.slides.forEach((s, idx) => {
      const kickerPrefix = s.kicker ? `[${s.kicker.toUpperCase()}] ` : ''
      lines.push(
        `## ${cuePrefix} ${idx + 1}: ${kickerPrefix}${s.heading}`,
        '',
        s.speakerNotes || s.bullets.join(' '),
        '',
        ''
      )
    })
  } else if (bp.sections.length > 0) {
    bp.sections.forEach((sec, idx) => {
      lines.push(`## ${cuePrefix} ${idx + 1}: ${sec.heading}`, '', sec.paragraphs.join('\n\n'), '', '')
    })
  }
  if (bp.citations.length > 0) {
    lines.push('## References', ...bp.citations.map((c) => `- ${c}`), '')
  }
  return lines.join('\n')
}

function cleanFileNameChars(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function sanitizeFileName(name: string): string {
  const clean = cleanFileNameChars(name)
  if (clean.length <= 72) return clean || 'Assignment Deliverable'
  // End at a word boundary so names never stop mid-word ("…for Informal Wor - Slides.pptx")
  const head = clean.slice(0, 72)
  const lastSpace = head.lastIndexOf(' ')
  return (lastSpace >= 36 ? head.slice(0, lastSpace) : head).replace(/[\s,;:(–—-]+$/, '') || 'Assignment Deliverable'
}

/** The file names this module gives a deliverable's files, by the title it writes them under. */
const DELIVERABLE_FILE_ENDINGS: Array<{ ending: string; kind: PortalDeliverableSummary['files'][number]['kind'] }> = [
  { ending: 'Teleprompter Script.md', kind: 'script' },
  { ending: 'Talking Points.docx', kind: 'docx' },
  { ending: 'Study Guide.docx', kind: 'docx' },
  { ending: 'Quick-Review Cues.md', kind: 'script' },
  { ending: 'Slides.pptx', kind: 'pptx' },
  { ending: 'Speaker Script.md', kind: 'script' },
  { ending: 'Paper.docx', kind: 'docx' },
  { ending: 'Paper.pdf', kind: 'pdf' }
]

/**
 * The folder a deliverable is written to: the course and the assignment's own title, so every run
 * of the same assignment writes into the same folder (the model's title changes from run to run).
 */
export function deliverableFolderName(courseName: string, assignmentTitle: string): string {
  return sanitizeFileName(`${courseName ? `${courseName} - ` : ''}${assignmentTitle}`)
}

/**
 * The files an earlier run wrote into this folder, as this module recorded them in `.blueprint.json`
 * (older folders recorded no list: the names this module gives the stored title's files). Bare
 * names only; nothing else in the folder is ever listed.
 */
function previousDeliverableFiles(folderPath: string): { files: Array<{ name: string; kind: string }>; writtenAt: number } {
  const stored = loadStoredBlueprint(folderPath) as (StoredBlueprint & { files?: unknown; updatedAt?: unknown }) | null
  if (!stored) return { files: [], writtenAt: 0 }
  const listed = Array.isArray(stored.files)
    ? (stored.files as unknown[])
        .map((f) => (f && typeof f === 'object' ? (f as Record<string, unknown>) : null))
        .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f!.name === 'string' && typeof f!.kind === 'string')
        .map((f) => ({ name: String(f.name), kind: String(f.kind) }))
    : typeof stored.blueprint?.title === 'string'
      ? DELIVERABLE_FILE_ENDINGS.map((e) => ({ name: `${sanitizeFileName(stored.blueprint.title)} - ${e.ending}`, kind: e.kind }))
      : []
  return {
    files: listed.filter((f) => f.name && basename(f.name) === f.name && !f.name.startsWith('.')),
    writtenAt: typeof stored.updatedAt === 'number' && Number.isFinite(stored.updatedAt) ? stored.updatedAt : 0
  }
}

/** A file changed this long after the app wrote it was changed by the student: it is theirs now. */
const STUDENT_EDIT_MARGIN_MS = 5_000

/**
 * Writes ready-to-review deliverables (.pptx, .docx, Teleprompter Speaker Script) to disk
 * and returns a clean UI summary object. The folder is named after the course and the assignment
 * (`assignmentTitle`, else the blueprint's title); a second run of the same assignment writes into
 * the same folder, and its files replace the earlier run's files of the same kind.
 */
export function writeDeliverableFiles(
  bp: DeliverableBlueprint,
  courseName: string,
  baseDir?: string,
  opts?: {
    exactFolderPath?: string
    contextFindings?: IntegrityFinding[]
    assignmentTitle?: string
    groundingSnapshot?: StoredGroundingSnapshot
  }
): PortalDeliverableSummary {
  const folderPath =
    opts?.exactFolderPath ||
    join(baseDir || deliverablesRoot(), deliverableFolderName(courseName, String(opts?.assignmentTitle || '').trim() || bp.title))
  mkdirSync(folderPath, { recursive: true })
  const existingStored = loadStoredBlueprint(folderPath)
  const { files: predecessors, writtenAt: predecessorsWrittenAt } = previousDeliverableFiles(folderPath)

  const safeTitle = sanitizeFileName(bp.title)
  const files: PortalDeliverableSummary['files'] = []

  if (bp.kind === 'video-script') {
    if (bp.slides.length > 0 || bp.sections.length > 0) {
      const scriptPath = join(folderPath, `${safeTitle} - Teleprompter Script.md`)
      writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })

      const sheetPath = join(folderPath, `${safeTitle} - Talking Points.docx`)
      writeFileSync(sheetPath, buildDocxBuffer(bp))
      files.push({ label: 'Talking-Points Sheet (.docx)', path: sheetPath, kind: 'docx' })
    }
  } else if (bp.kind === 'study-guide') {
    if (bp.sections.length > 0 || bp.slides.length > 0) {
      const guidePath = join(folderPath, `${safeTitle} - Study Guide.docx`)
      writeFileSync(guidePath, buildDocxBuffer(bp))
      files.push({ label: 'Study Guide & Formulas (.docx)', path: guidePath, kind: 'docx' })

      const cuesPath = join(folderPath, `${safeTitle} - Quick-Review Cues.md`)
      writeFileSync(cuesPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Quick-Review Cues (.md)', path: cuesPath, kind: 'script' })
    }
  } else {
    if (bp.slides.length > 0 && (bp.kind === 'presentation' || bp.kind === 'mixed' || bp.kind === 'project')) {
      const pptxPath = join(folderPath, `${safeTitle} - Slides.pptx`)
      writeFileSync(pptxPath, buildPptxBuffer(bp))
      files.push({ label: 'Slide Deck (.pptx)', path: pptxPath, kind: 'pptx' })

      const scriptPath = join(folderPath, `${safeTitle} - Speaker Script.md`)
      writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })
    }

    if (bp.sections.length > 0 && (bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project')) {
      const docxPath = join(folderPath, `${safeTitle} - Paper.docx`)
      writeFileSync(docxPath, buildDocxBuffer(bp))
      files.push({ label: 'Paper Draft (.docx)', path: docxPath, kind: 'docx' })
    }
  }

  // Persist a hidden blueprint so a finished deliverable can be refined in-app later with a
  // one-line tweak (no re-run, no copy-paste). Intentionally NOT added to `files` so that
  // summary.files stays strictly the .pptx/.docx/.md deliverables that tests & UI expect.
  // The earlier run's files of a kind this run wrote again are replaced: removed unless this run
  // wrote the same name. Only names this module recorded or gives; never anything else in the folder.
  const written = new Set(files.map((f) => basename(f.path)))
  const kindsWritten = new Set(files.map((f) => f.kind))
  for (const old of predecessors) {
    if (written.has(old.name) || !kindsWritten.has(old.kind as PortalDeliverableSummary['files'][number]['kind'])) continue
    try {
      const p = join(folderPath, old.name)
      const st = statSync(p)
      // A file the student changed after the app wrote it is never removed (when the app wrote it
      // is unknown for a folder from before this record: such a file is kept too)
      const studentChanged = predecessorsWrittenAt <= 0 || st.mtimeMs > predecessorsWrittenAt + STUDENT_EDIT_MARGIN_MS
      if (st.isFile() && !studentChanged) unlinkSync(p)
    } catch {
      // Already gone
    }
  }
  const kept = predecessors.filter((old) => !written.has(old.name) && !kindsWritten.has(old.kind as PortalDeliverableSummary['files'][number]['kind']) && existsSync(join(folderPath, old.name)))
  const preservedGrounding = opts?.groundingSnapshot ?? existingStored?.groundingSnapshot
  try {
    writeFileSync(
      join(folderPath, DELIVERABLE_BLUEPRINT_FILE),
      JSON.stringify(
        {
          blueprint: bp,
          courseName,
          updatedAt: Date.now(),
          ...(preservedGrounding ? { groundingSnapshot: preservedGrounding } : {}),
          // What this module wrote here (this run's files and earlier ones it kept), so the next run
          // replaces exactly these and nothing else
          files: [...files.map((f) => ({ name: basename(f.path), kind: f.kind })), ...kept]
        },
        null,
        2
      ),
      'utf8'
    )
  } catch {
    // Best-effort only; in-app refinement will gracefully fall back if this is unavailable.
  }

  // Output-integrity check: read the files back and confirm everything the model wrote reached
  // them (bucket D), plus any context the model was denied (bucket A). Saved beside the files.
  let humanSteps = bp.humanStepsRemaining
  try {
    const report = auditDeliverableFiles(bp, files, opts?.contextFindings ?? [])
    writeFileSync(join(folderPath, DELIVERABLE_INTEGRITY_FILE), JSON.stringify(report, null, 2), 'utf8')
    // Tell the student plainly where something had to be shortened or is missing, so they check it
    const outputIssues = report.findings.filter((f) => f.bucket === 'D')
    if (outputIssues.length > 0) {
      const places = [...new Set(outputIssues.map((f) => f.where.split(' · ').slice(0, 2).join(' ').replace(/ "[^"]*"?$/, '')))]
      humanSteps = [
        `Check ${places.slice(0, 4).join(', ')}${places.length > 4 ? ' and more' : ''}: some text had to be shortened to fit — read it over before you submit or present.`,
        ...humanSteps
      ]
    }
  } catch {
    // Diagnostic only — never block delivering the files.
  }

  const references = referenceCounts(bp)
  return {
    kind: bp.kind,
    folderPath,
    files,
    humanSteps,
    ...(references ? { references } : {})
  }
}

/**
 * When the stated format asks to hand in a PDF and a paper `.docx` was built, renders a real
 * print-ready `.pdf` directly alongside it via Electron's `printToPDF()` and attaches it to the
 * summary. Keeps `writeDeliverableFiles` synchronous and degrades cleanly to the `.docx` +
 * `convert-file` fallback when PDF rendering is unavailable.
 */
export async function maybeAttachPdfDeliverable(
  bp: DeliverableBlueprint,
  summary: PortalDeliverableSummary,
  opts?: {
    course?: string
    themeId?: DeckThemeId
    visualLanguage?: VisualLanguageId
    customTemplatePath?: string
    allowNetworkMedia?: boolean
    contextFindings?: IntegrityFinding[]
  }
): Promise<PortalDeliverableSummary> {
  let currentSummary = summary

  // Upgrade generated `.pptx` decks with multi-language non-template visual engine (or custom `.pptx` master)
  // (keeps sync `writeDeliverableFiles` intact as an instant fallback).
  const pptxFile = currentSummary.files.find((f) => f.kind === 'pptx')
  let pptxUpgraded = false
  if (pptxFile && bp.slides.length > 0) {
    try {
      const rich = await buildRichPptxBuffer(bp, {
        course: opts?.course || bp.subtitle,
        themeId: opts?.themeId,
        visualLanguage: opts?.visualLanguage,
        customTemplatePath: opts?.customTemplatePath,
        allowNetworkMedia: opts?.allowNetworkMedia
      })
      if (rich.buffer.length > 4096) {
        writeFileSync(pptxFile.path, rich.buffer)
        pptxUpgraded = true
      }
    } catch {
      // Non-fatal: sync `.pptx` written by writeDeliverableFiles remains intact
    }
  }
  // Re-run output integrity audit AFTER the rich `.pptx` replaces the sync fallback so
  // `.integrity.json` and `.scorecard.json` reflect the actual file the student opens.
  if (pptxUpgraded) {
    try {
      const report = auditDeliverableFiles(bp, currentSummary.files, opts?.contextFindings ?? [])
      writeFileSync(join(currentSummary.folderPath, DELIVERABLE_INTEGRITY_FILE), JSON.stringify(report, null, 2), 'utf8')
      const cleanedSteps = currentSummary.humanSteps.filter(
        (step) => !/^Check .+: some text had to be shortened to fit/i.test(step)
      )
      const outputIssues = report.findings.filter((f) => f.bucket === 'D')
      if (outputIssues.length > 0) {
        const places = [...new Set(outputIssues.map((f) => f.where.split(' · ').slice(0, 2).join(' ').replace(/ "[^"]*"?$/, '')))]
        currentSummary = {
          ...currentSummary,
          humanSteps: [
            `Check ${places.slice(0, 4).join(', ')}${places.length > 4 ? ' and more' : ''}: some text had to be shortened to fit — read it over before you submit or present.`,
            ...cleanedSteps
          ]
        }
      } else if (cleanedSteps.length !== currentSummary.humanSteps.length) {
        currentSummary = { ...currentSummary, humanSteps: cleanedSteps }
      }
    } catch {
      // Diagnostic only — never block delivering the files.
    }
  }

  // Attach an editable multi-sheet `.xlsx` workbook with live Excel formulas whenever the
  // deliverable contains quantitative data tables.
  if (!currentSummary.files.some((f) => f.kind === 'xlsx')) {
    const quantTables = extractQuantTablesFromBlueprint(bp)
    if (quantTables.length > 0) {
      try {
        const xlsxBuf = await buildXlsxBuffer({
          title: bp.title,
          subtitle: bp.subtitle,
          tables: quantTables
        })
        if (xlsxBuf.length > 2048) {
          const xlsxPath = join(
            currentSummary.folderPath,
            `${sanitizeFileName(bp.title)} - Data & Model.xlsx`
          )
          writeFileSync(xlsxPath, xlsxBuf)
          currentSummary = {
            ...currentSummary,
            files: [
              ...currentSummary.files,
              { label: 'Data & Model (.xlsx)', path: xlsxPath, kind: 'xlsx' }
            ]
          }
        }
      } catch {
        // Non-fatal: primary deck/paper files remain intact
      }
    }
  }

  if (bp.statedFormat?.fileType !== 'pdf') return currentSummary
  if (bp.kind !== 'paper' && bp.kind !== 'mixed' && bp.kind !== 'project') return currentSummary
  if (currentSummary.files.some((f) => f.kind === 'pdf')) return currentSummary
  const docxFile = currentSummary.files.find((f) => f.kind === 'docx')
  if (!docxFile) return currentSummary

  const pdfPath = /\.docx$/i.test(docxFile.path)
    ? docxFile.path.replace(/\.docx$/i, '.pdf')
    : join(currentSummary.folderPath, `${sanitizeFileName(bp.title)} - Paper.pdf`)
  const res = await exportDeliverablePdf(bp, pdfPath)
  if (!res.ok || !res.path) return currentSummary

  const pdfFile: PortalDeliverableSummary['files'][number] = {
    label: 'Paper (.pdf)',
    path: res.path,
    kind: 'pdf'
  }
  try {
    const stored = loadStoredBlueprint(currentSummary.folderPath) as (StoredBlueprint & { files?: Array<{ name: string; kind: string }> }) | null
    if (stored && Array.isArray(stored.files)) {
      const pdfName = basename(res.path)
      const nextFiles = stored.files.some((f) => f.name === pdfName && f.kind === 'pdf')
        ? stored.files
        : [...stored.files, { name: pdfName, kind: 'pdf' }]
      writeFileSync(
        join(currentSummary.folderPath, DELIVERABLE_BLUEPRINT_FILE),
        JSON.stringify({ ...stored, files: nextFiles }, null, 2),
        'utf8'
      )
    }
  } catch {
    // Best-effort metadata sync only
  }
  return {
    ...currentSummary,
    files: [...currentSummary.files, pdfFile]
  }
}

/** The reference check's counts for a blueprint that went through it (undefined otherwise). */
export function referenceCounts(bp: Pick<DeliverableBlueprint, 'referenceCheck'>): DeliverableReferenceCounts | undefined {
  const r = bp.referenceCheck
  if (!r) return undefined
  return { verified: r.verified, titleMismatch: r.titleMismatch.length, noSentSource: r.noSentSource.length }
}

const DELIVERABLE_BLUEPRINT_FILE = '.blueprint.json'
const DELIVERABLE_INTEGRITY_FILE = '.integrity.json'

/** The output-integrity report written beside a deliverable (null if missing). */
export function readDeliverableIntegrityReport(folderPath: string): IntegrityReport | null {
  try {
    const raw = join(folderPath, DELIVERABLE_INTEGRITY_FILE)
    if (!existsSync(raw)) return null
    return JSON.parse(readFileSync(raw, 'utf8')) as IntegrityReport
  } catch {
    return null
  }
}

export interface StoredGroundingSnapshot {
  /** Bounded course-material excerpts so Refine can pull real evidence on demand */
  courseContextBlock?: string
  /** Course source titles & kinds attached at build time */
  courseSources?: Array<{ title: string; sourceKind: string }>
  /** Bounded rubric / requirement checklist + assignment instructions */
  assignmentSpecBlock?: string
}

export interface StoredBlueprint {
  blueprint: DeliverableBlueprint
  courseName?: string
  updatedAt?: number
  groundingSnapshot?: StoredGroundingSnapshot
  files?: Array<{ name: string; kind: string }>
}

const UNDO_SNAPSHOT_DIR = '.undo-snapshot'

/** Counts total substantive words across a blueprint's sections and slides. */
export function countBlueprintTotalWords(bp: DeliverableBlueprint): number {
  const parts: string[] = []
  for (const sec of bp.sections || []) {
    if (sec.heading) parts.push(sec.heading)
    if (Array.isArray(sec.paragraphs)) parts.push(...sec.paragraphs)
  }
  for (const sl of bp.slides || []) {
    if (sl.heading) parts.push(sl.heading)
    if (Array.isArray(sl.bullets)) parts.push(...sl.bullets)
    if (sl.speakerNotes) parts.push(sl.speakerNotes)
  }
  return parts.join(' ').trim().split(/\s+/).filter(Boolean).length
}

/**
 * Saves a complete point-in-time backup of all files in a deliverable folder to `.undo-snapshot/`
 * before Refine rewrites them, enabling reliable 1-click Undo.
 */
export function saveDeliverableUndoSnapshot(folderPath: string): boolean {
  try {
    if (!existsSync(folderPath)) return false
    const snapDir = join(folderPath, UNDO_SNAPSHOT_DIR)
    if (existsSync(snapDir)) rmSync(snapDir, { recursive: true, force: true })
    mkdirSync(snapDir, { recursive: true })
    let copied = 0
    for (const entry of readdirSync(folderPath)) {
      if (entry === UNDO_SNAPSHOT_DIR) continue
      const src = join(folderPath, entry)
      try {
        if (!statSync(src).isFile()) continue
        copyFileSync(src, join(snapDir, entry))
        copied += 1
      } catch {
        // Ignore unreadable transient files
      }
    }
    return copied > 0
  } catch {
    return false
  }
}

/**
 * Restores the previous deliverable snapshot from `.undo-snapshot/` and removes the backup folder.
 * Returns the restored `PortalDeliverableSummary`, or `null` if no snapshot exists.
 */
export function restoreDeliverableUndoSnapshot(folderPath: string): PortalDeliverableSummary | null {
  const snapDir = join(folderPath, UNDO_SNAPSHOT_DIR)
  if (!existsSync(snapDir)) return null
  try {
    const snapEntries = readdirSync(snapDir).filter((e) => {
      try {
        return statSync(join(snapDir, e)).isFile()
      } catch {
        return false
      }
    })
    if (snapEntries.length === 0) return null
    const snapSet = new Set(snapEntries)

    // Remove any files added by the refined run that did not exist in the snapshot
    for (const cur of readdirSync(folderPath)) {
      if (cur === UNDO_SNAPSHOT_DIR || snapSet.has(cur)) continue
      const p = join(folderPath, cur)
      try {
        if (statSync(p).isFile()) unlinkSync(p)
      } catch {
        // Ignore
      }
    }
    // Restore backed-up files byte-for-byte
    for (const entry of snapEntries) {
      copyFileSync(join(snapDir, entry), join(folderPath, entry))
    }
    rmSync(snapDir, { recursive: true, force: true })

    const restored = loadStoredBlueprint(folderPath)
    if (!restored) return null
    const bp = restored.blueprint
    const labelForKind = (kind: string, name: string): string => {
      if (kind === 'pptx' || name.endsWith('.pptx')) return 'Presentation Deck (.pptx)'
      if (kind === 'pdf' || name.endsWith('.pdf')) return 'PDF Document (.pdf)'
      if (kind === 'script' || name.endsWith('.md')) return 'Teleprompter Script (.md)'
      if (kind === 'xlsx' || name.endsWith('.xlsx')) return 'Data Workbook (.xlsx)'
      return 'Paper Draft (.docx)'
    }
    const kindOf = (rawKind: string, name: string): PortalDeliverableSummary['files'][number]['kind'] => {
      if (rawKind === 'pptx' || name.endsWith('.pptx')) return 'pptx'
      if (rawKind === 'pdf' || name.endsWith('.pdf')) return 'pdf'
      if (rawKind === 'script' || name.endsWith('.md')) return 'script'
      if (rawKind === 'xlsx' || name.endsWith('.xlsx')) return 'xlsx'
      return 'docx'
    }
    const recorded = Array.isArray(restored.files) && restored.files.length > 0
      ? restored.files
          .filter((f) => existsSync(join(folderPath, f.name)))
          .map((f) => {
            const k = kindOf(f.kind, f.name)
            return { label: labelForKind(k, f.name), path: join(folderPath, f.name), kind: k }
          })
      : readdirSync(folderPath)
          .filter((name) => /\.(pptx|docx|pdf|md|xlsx)$/i.test(name))
          .map((name) => {
            const k = kindOf('', name)
            return { label: labelForKind(k, name), path: join(folderPath, name), kind: k }
          })
    return {
      kind: bp.kind,
      folderPath,
      files: recorded,
      humanSteps: bp.humanStepsRemaining || [],
      ...(restored.groundingSnapshot?.courseSources?.length
        ? { groundedSources: restored.groundingSnapshot.courseSources }
        : {})
    }
  } catch {
    return null
  }
}

/**
 * Translates structured critique chips into explicit, verifiable editing constraints so Refine
 * executes the exact fix requested without drifting or breaking other parts.
 */
export function buildTagAwareRefineDirectives(
  tags: RefineCritiqueTag[] | undefined,
  existingWords: number,
  existingSlideCount: number,
  existingSectionCount: number
): string {
  if (!tags || tags.length === 0) return ''
  const lines: string[] = ['<targeted_fix_constraints>']
  const set = new Set(tags)
  if (set.has('too-long')) {
    const target = existingWords > 0 ? Math.max(80, Math.round(existingWords * 0.75)) : 0
    lines.push(
      target > 0
        ? `- LENGTH REDUCTION (required): Cut total length by ~20–30% (from ~${existingWords} words down to ~${target} words) by tightening wordy prose and removing redundancy. Do NOT drop slides, sections, or verified citations.`
        : '- LENGTH REDUCTION (required): Tighten prose by ~20–30% without dropping slides, sections, or verified citations.'
    )
  }
  if (set.has('add-detail')) {
    const target = existingWords > 0 ? Math.round(existingWords * 1.25) : 0
    lines.push(
      target > 0
        ? `- DEPTH EXPANSION (required): Expand analysis by ~20–30% (from ~${existingWords} words to ~${target} words) with concrete mechanisms, evidence from <course_materials>, and clearer reasoning.`
        : '- DEPTH EXPANSION (required): Deepen analysis by ~20–30% with concrete evidence and explanations.'
    )
  }
  if (set.has('too-formal')) {
    lines.push(
      '- NATURAL STUDENT VOICE (required): Replace stiff academic filler ("furthermore", "moreover", "delve into", "it is imperative that", "in conclusion") with direct, conversational student phrasing, varied sentence rhythm, and natural contractions.'
    )
  }
  if (set.has('needs-course-material')) {
    lines.push(
      '- COURSE GROUNDING (required): Weave specific readings, authors, concepts, data, or lecture examples directly from <course_materials> into the body paragraphs, slide bullets, and speaker notes. Never invent sources not in <course_materials>.'
    )
  }
  if (set.has('missed-requirement')) {
    lines.push(
      '- RUBRIC COMPLETENESS (required): Audit every line of <assignment_requirements> and explicitly add any missing sub-question, criterion, or required component while preserving everything already covered.'
    )
  }
  if (set.has('fix-formatting')) {
    lines.push(
      '- STRUCTURE & FORMATTING (required): Clean up headings, paragraph transitions, and visual pacing so each section/slide has one clear focus and zero clutter.'
    )
  }
  if (existingSlideCount > 0) {
    lines.push(`- PRESERVE STRUCTURE: Keep all ${existingSlideCount} slides unless the student explicitly asked to add or remove slides.`)
  }
  if (existingSectionCount > 0) {
    lines.push(`- PRESERVE STRUCTURE: Keep all ${existingSectionCount} sections unless the student explicitly asked to add or remove sections.`)
  }
  lines.push('</targeted_fix_constraints>')
  return lines.join('\n')
}

export interface RefineGuardOutcome {
  blueprint: DeliverableBlueprint
  changeReceipt: string
  guardNote?: string
  rejectedReason?: string
}

/**
 * Deterministic post-refine regression guard: verifies the refined blueprint did not collapse,
 * drop slides/sections unintentionally, or lose verified citations, and builds a plain-English
 * change receipt so the student immediately sees what changed.
 */
export function guardRefinedBlueprint(
  existing: DeliverableBlueprint,
  candidate: DeliverableBlueprint,
  refineInstruction: string,
  tags?: RefineCritiqueTag[]
): RefineGuardOutcome {
  const wordsBefore = countBlueprintTotalWords(existing)
  const wordsAfter = countBlueprintTotalWords(candidate)
  const allowSlideDrop = /\b(fewer slides|remove slide|cut slide|delete slide|drop slide|reduce to \d+ slides|\d+ slides)\b/i.test(
    refineInstruction
  )
  const allowSectionDrop = /\b(fewer sections|remove section|cut section|delete section|drop section)\b/i.test(
    refineInstruction
  )

  // Hard collapse guard: never replace a real draft with an empty or truncated model output
  if (wordsBefore >= 80 && wordsAfter < Math.max(25, Math.round(wordsBefore * 0.25))) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision came back too short (${wordsAfter} words vs ${wordsBefore} before), so your previous files were kept untouched. Try phrasing the tweak more specifically.`
    }
  }
  if (!allowSlideDrop && existing.slides.length >= 3 && candidate.slides.length < Math.ceil(existing.slides.length * 0.6)) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision accidentally dropped slides (${candidate.slides.length} vs ${existing.slides.length} before), so your previous files were kept untouched.`
    }
  }
  if (!allowSectionDrop && existing.sections.length >= 3 && candidate.sections.length < Math.ceil(existing.sections.length * 0.6)) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision accidentally dropped sections (${candidate.sections.length} vs ${existing.sections.length} before), so your previous files were kept untouched.`
    }
  }

  // Repair any individual empty slide/section by falling back to the matching existing slot
  const guardNotes: string[] = []
  const repairedSlides = candidate.slides.map((sl, idx) => {
    const hasContent = (sl.bullets?.length ?? 0) > 0 || Boolean(sl.speakerNotes?.trim()) || Boolean(sl.callout?.trim())
    if (!hasContent && existing.slides[idx]) {
      guardNotes.push(`Kept slide ${idx + 1} content from the previous version so nothing went blank.`)
      return existing.slides[idx]
    }
    return sl
  })
  const repairedSections = candidate.sections.map((sec, idx) => {
    const hasContent = (sec.paragraphs?.length ?? 0) > 0
    if (!hasContent && existing.sections[idx]) {
      guardNotes.push(`Kept section "${existing.sections[idx].heading}" so nothing went blank.`)
      return existing.sections[idx]
    }
    return sec
  })

  const finalBp: DeliverableBlueprint = {
    ...candidate,
    slides: repairedSlides,
    sections: repairedSections
  }
  const finalWords = countBlueprintTotalWords(finalBp)
  const deltaPct = wordsBefore > 0 ? Math.round(((finalWords - wordsBefore) / wordsBefore) * 100) : 0

  const tagSet = new Set(tags ?? [])
  if (tagSet.has('too-long') && deltaPct > 5) {
    guardNotes.push('The revision came out slightly longer than before — click Undo or ask for a specific word limit if you want it shorter.')
  } else if (tagSet.has('add-detail') && deltaPct < -5) {
    guardNotes.push('The revision came out shorter than before — click Undo or name which section to expand.')
  }

  const receiptParts: string[] = []
  if (wordsBefore > 0 && finalWords > 0) {
    if (deltaPct <= -5) {
      receiptParts.push(`${Math.abs(deltaPct)}% shorter (${wordsBefore} → ${finalWords} words)`)
    } else if (deltaPct >= 5) {
      receiptParts.push(`${deltaPct}% more detailed (${wordsBefore} → ${finalWords} words)`)
    } else {
      receiptParts.push(`Updated (${wordsBefore} → ${finalWords} words)`)
    }
  } else {
    receiptParts.push('Files updated')
  }
  if (finalBp.slides.length > 0) receiptParts.push(`${finalBp.slides.length} slides`)
  if (finalBp.sections.length > 0) receiptParts.push(`${finalBp.sections.length} sections`)
  if (finalBp.citations.length > 0) receiptParts.push(`${finalBp.citations.length} source${finalBp.citations.length === 1 ? '' : 's'} kept`)

  return {
    blueprint: finalBp,
    changeReceipt: receiptParts.join(' · '),
    ...(guardNotes.length > 0 ? { guardNote: guardNotes.join(' ') } : {})
  }
}

/** Loads a persisted `.blueprint.json` from a deliverable folder (null if missing/invalid). */
export function loadStoredBlueprint(folderPath: string): StoredBlueprint | null {
  try {
    const raw = join(folderPath, DELIVERABLE_BLUEPRINT_FILE)
    if (!existsSync(raw)) return null
    const parsed = JSON.parse(readFileSync(raw, 'utf8')) as StoredBlueprint
    if (!parsed || typeof parsed !== 'object' || !parsed.blueprint) return null
    return parsed
  } catch {
    return null
  }
}

const SLIDE_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    kicker: { type: Type.STRING },
    heading: { type: Type.STRING },
    layout: { type: Type.STRING },
    bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
    callout: { type: Type.STRING },
    leftHeading: { type: Type.STRING },
    rightHeading: { type: Type.STRING },
    calloutHeading: { type: Type.STRING },
    rightColumn: { type: Type.ARRAY, items: { type: Type.STRING } },
    tableRows: {
      type: Type.ARRAY,
      items: { type: Type.ARRAY, items: { type: Type.STRING } }
    },
    metrics: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          label: { type: Type.STRING },
          detail: { type: Type.STRING }
        },
        required: ['value', 'label']
      }
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepTitle: { type: Type.STRING },
          detail: { type: Type.STRING }
        },
        required: ['stepTitle', 'detail']
      }
    },
    imageQuery: { type: Type.STRING },
    sectionLabel: { type: Type.STRING },
    icon: { type: Type.STRING },
    speakerNotes: { type: Type.STRING }
  },
  required: ['heading', 'bullets', 'speakerNotes']
}

const SECTION_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    heading: { type: Type.STRING },
    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['heading', 'paragraphs']
}

const DELIVERABLE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'sections', 'citations', 'humanStepsRemaining']
}

const PRESENTATION_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'citations', 'humanStepsRemaining']
}

const PAPER_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'sections', 'citations']
}

function normalizeSlideLayout(raw: unknown): DeliverableSlideLayout {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (
    val === 'two-column' ||
    val === 'callout' ||
    val === 'table' ||
    val === 'metrics' ||
    val === 'process' ||
    val === 'photo-split' ||
    val === 'chart-split' ||
    val === 'diagram' ||
    val === 'statement' ||
    val === 'roadmap' ||
    val === 'timeline' ||
    val === 'comparison'
  ) {
    return val
  }
  return 'bullets'
}

function normalizeMetricCards(raw: unknown): DeliverableMetricCard[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const cards = raw
    .map((m) => {
      if (!m || typeof m !== 'object') return null
      const r = m as Record<string, unknown>
      const value = typeof r.value === 'string' ? r.value.trim() : String(r.value ?? '').trim()
      const label = typeof r.label === 'string' ? r.label.trim() : ''
      if (!value || !label) return null
      const detail = typeof r.detail === 'string' && r.detail.trim() ? r.detail.trim() : undefined
      return { value, label, ...(detail ? { detail } : {}) } as DeliverableMetricCard
    })
    .filter((m): m is DeliverableMetricCard => Boolean(m))
    .slice(0, 3)
  return cards.length > 0 ? cards : undefined
}

function normalizeProcessSteps(raw: unknown): DeliverableProcessStep[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const steps = raw
    .map((st) => {
      if (!st || typeof st !== 'object') return null
      const r = st as Record<string, unknown>
      const stepTitle = typeof r.stepTitle === 'string' ? r.stepTitle.trim() : ''
      const detail = typeof r.detail === 'string' ? r.detail.trim() : ''
      if (!stepTitle) return null
      return { stepTitle, detail } as DeliverableProcessStep
    })
    .filter((s): s is DeliverableProcessStep => Boolean(s))
    .slice(0, 6)
  return steps.length >= 2 ? steps : undefined
}

function normalizeSlideSpec(raw: unknown): DeliverableSlideSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  if (!heading) return null
  const bullets = Array.isArray(r.bullets)
    ? r.bullets.map((b) => String(b ?? '').trim()).filter(Boolean)
    : []
  const speakerNotes = typeof r.speakerNotes === 'string' ? r.speakerNotes.trim() : ''
  const kicker = typeof r.kicker === 'string' && r.kicker.trim() ? r.kicker.trim() : undefined
  const callout = typeof r.callout === 'string' && r.callout.trim() ? r.callout.trim() : undefined
  const leftHeading =
    typeof r.leftHeading === 'string' && r.leftHeading.trim() ? r.leftHeading.trim() : undefined
  const rightHeading =
    typeof r.rightHeading === 'string' && r.rightHeading.trim()
      ? r.rightHeading.trim()
      : undefined
  const calloutHeading =
    typeof r.calloutHeading === 'string' && r.calloutHeading.trim()
      ? r.calloutHeading.trim()
      : undefined
  const rightColumn = Array.isArray(r.rightColumn)
    ? r.rightColumn.map((c) => String(c ?? '').trim()).filter(Boolean)
    : undefined
  const tableRows = Array.isArray(r.tableRows)
    ? r.tableRows
        .map((row) =>
          Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
        )
        .filter((row) => row.some(Boolean))
    : undefined
  const metrics = normalizeMetricCards(r.metrics)
  const steps = normalizeProcessSteps(r.steps)
  const layout = normalizeSlideLayout(r.layout)
  const imageQuery = typeof r.imageQuery === 'string' && r.imageQuery.trim() ? r.imageQuery.trim() : undefined
  const sectionLabel =
    typeof r.sectionLabel === 'string' && r.sectionLabel.trim() ? r.sectionLabel.trim().slice(0, 48) : undefined
  const icon = typeof r.icon === 'string' && r.icon.trim() ? r.icon.trim().toLowerCase() : undefined

  return {
    heading,
    bullets,
    speakerNotes,
    ...(kicker ? { kicker } : {}),
    ...(sectionLabel ? { sectionLabel } : {}),
    ...(icon ? { icon } : {}),
    layout,
    ...(callout ? { callout } : {}),
    ...(leftHeading ? { leftHeading } : {}),
    ...(rightHeading ? { rightHeading } : {}),
    ...(calloutHeading ? { calloutHeading } : {}),
    ...(rightColumn && rightColumn.length > 0 ? { rightColumn } : {}),
    ...(tableRows && tableRows.length >= 2 ? { tableRows } : {}),
    ...(metrics ? { metrics } : {}),
    ...(steps ? { steps } : {}),
    ...(imageQuery ? { imageQuery } : {})
  }
}

function normalizeSectionSpec(raw: unknown): DeliverableSectionSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  const paragraphs = Array.isArray(r.paragraphs)
    ? r.paragraphs.map((p) => String(p ?? '').trim()).filter(Boolean)
    : []
  if (!heading || paragraphs.length === 0) return null
  return { heading, paragraphs }
}

/** Generic, fabricated placeholder "citations" that models invent when they lack real sources. */
const FABRICATED_CITATION_RE =
  /\b(course\s+readings?|lecture\s+notes?|class\s+(?:lecture\s+)?notes?|course\s+materials?|lecture\s+slides?|course\s+lecture|assigned\s+readings?|readings?\s+and\s+lecture|course\s+pack|class\s+handouts?|course\s+slides?)\b/i

/**
 * Builds a normalized dedup key from a citation using author-surname + year when both are present
 * (so "Sen, A. (1999)" and "Sen 1999. Development as Freedom." collapse to one), else a title prefix.
 */
function citationSurname(raw: string): string {
  const head = raw.toLowerCase().split(/[,(]/)[0] || ''
  return (head.match(/[a-z][a-z'’-]{2,}/g) || [])[0] || ''
}

function normalizeCitationKey(raw: string): string {
  const text = raw.toLowerCase()
  const yearMatch = text.match(/\b(?:19|20)\d{2}[a-z]?\b/)
  const year = yearMatch ? yearMatch[0].replace(/[a-z]$/, '') : ''
  const surnameToken = citationSurname(raw)
  const titlePrefix = text.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 6).join(' ')
  if (surnameToken && year) return `${surnameToken}|${year}`
  return titlePrefix
}

const CITATION_TITLE_STOPWORDS = new Set([
  'the', 'of', 'and', 'an', 'on', 'in', 'for', 'to', 'with', 'from', 'by', 'at', 'as'
])

/** Best-effort title words (APA "Author. (Year). Title." / MLA "Author. 'Title.'" / "Author. Title."). */
function citationTitleTokens(raw: string): Set<string> {
  let title = ''
  const apa = raw.match(/\((?:19|20)\d{2}[a-z]?\)\.?\s*(.+)/)
  if (apa) {
    title = apa[1].split(/\.\s|\s\[/)[0]
  } else {
    const quoted = raw.match(/[“"‘]([^“”"’]{4,})[”"’]|\s'([^']{4,})'/)
    title = quoted ? quoted[1] || quoted[2] || '' : raw.split(/\.\s/).slice(1, 2).join(' ')
  }
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length >= 3 && !CITATION_TITLE_STOPWORDS.has(w))
  )
}

/**
 * Same author + near-identical title = same work, even when the model gives two different years or
 * styles ("Hernandez (2021) Ecofeminism Explained" vs "Hernandez (2020) Ecofeminism Explained").
 * Overlap coefficient >= 0.85 keeps genuinely different works by one author apart
 * (e.g. Nussbaum 2000 vs Nussbaum 2011 share 4/5 title words = 0.8).
 */
function isSameWork(
  a: { surname: string; tokens: Set<string> },
  b: { surname: string; tokens: Set<string> }
): boolean {
  if (!a.surname || a.surname !== b.surname) return false
  if (a.tokens.size < 2 || b.tokens.size < 2) return false
  let shared = 0
  for (const t of a.tokens) if (b.tokens.has(t)) shared++
  return shared / Math.min(a.tokens.size, b.tokens.size) >= 0.85
}

/**
 * Cleans and strictly deduplicates citations across all generation stages:
 * - strips leading bullet markers,
 * - drops fabricated generic placeholders ("Course Readings and Lecture Notes", etc.)
 *   UNLESS they actually match a real fetched course-source title,
 * - collapses the same source cited twice (normalized author+year, then title prefix).
 */
export function cleanAndDedupeCitations(
  lists: string[][],
  courseSources?: Array<{ title: string; sourceKind: string }>
): string[] {
  const sourceTitles = (courseSources || [])
    .map((s) =>
      String(s.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
    )
    .filter((t) => t.length >= 6)
  const seen = new Set<string>()
  const keptWorks: Array<{ surname: string; tokens: Set<string> }> = []
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const cite = String(raw || '').replace(/^[•▪▸\-–—*\s]+/, '').trim()
      if (!cite) continue
      const normalized = cite.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (FABRICATED_CITATION_RE.test(cite)) {
        const matchesRealSource = sourceTitles.some(
          (t) => normalized.includes(t) || t.includes(normalized)
        )
        if (!matchesRealSource) continue
      }
      const key = normalizeCitationKey(cite)
      if (!key || seen.has(key)) continue
      const work = { surname: citationSurname(cite), tokens: citationTitleTokens(cite) }
      if (keptWorks.some((k) => isSameWork(k, work))) continue
      seen.add(key)
      keptWorks.push(work)
      out.push(cite)
    }
  }
  return out
}

// ── Reference check: every reference must match a source that was sent to the writer ────────

const REFERENCE_NAME_STOPWORDS = new Set([
  ...CITATION_TITLE_STOPWORDS,
  'eds', 'ed', 'et', 'al', 'inc', 'ltd', 'llc', 'press', 'university', 'publishing', 'publishers'
])
/** Words in a file/page title that never identify a work (terms, years, file noise). */
const SOURCE_TITLE_NOISE = new Set(['fall', 'spring', 'summer', 'winter', 'pdf', 'docx', 'pptx', 'final', 'draft', 'copy', 'version'])

function referenceTokens(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
}

/** Distinctive author words: the segment before "(Year)" (APA) or the first sentence, minus initials. */
function citationAuthorSegment(cite: string): string {
  const yearIdx = cite.search(/\((?:19|20)\d{2}[a-z]?[^)]*\)|\(n\.d\.\)/i)
  return yearIdx > 0 ? cite.slice(0, yearIdx) : cite.split(/\.\s/)[0] || ''
}
function citationAuthorTokens(cite: string): string[] {
  const segment = citationAuthorSegment(cite)
  return [...new Set(referenceTokens(segment).filter((w) => w.length >= 3 && !REFERENCE_NAME_STOPWORDS.has(w) && !/^\d+$/.test(w)))]
}

/**
 * A source that was SENT to the writer, known by its own identity (applyReferenceCheck):
 *  - `title`: its title as the course lists it, or the retrieved research record's title;
 *  - `head`: the start of its own text (SOURCE_HEAD_CHARS), where a paper, chapter, slide deck or
 *    article prints its own title and authors. Only material documents have one (readings, slides,
 *    transcripts, the student's own files). An instruction-type source (instructions, rubric,
 *    syllabus) or a post board is known by its title alone: the works named in its body (a
 *    syllabus's reading list, a post mentioning a book) are other works, not that source;
 *  - `authors` / `year` / `doi`: what a retrieved research record carries (its "Cite as" line).
 */
export interface SentSource {
  title: string
  kind: string
  origin: 'course' | 'research'
  head?: string
  authors?: string
  year?: string
  doi?: string
}

/** Source kinds whose own text opens with the work's title and authors. */
const HEAD_IDENTITY_KINDS = new Set(['reading', 'slides', 'transcript', 'lecture', 'local-file'])

/**
 * How much of a material source's own text counts as its head: 800 characters, about 120–140
 * words. A paper's or chapter's first page prints a journal or running-head line, the title, a
 * subtitle and the authors with their affiliations within roughly its first 100 words; a slide
 * deck's title slide and a web article's headline and byline are shorter. Past that window is the
 * work's body, where it names OTHER works (its literature review, its bibliography at the end),
 * and those must not stand for the source itself.
 */
export const SOURCE_HEAD_CHARS = 800

const SOURCE_HEAD_LINE_RE = /^\[Source \d+ \| ([^\]]+)\] (.*)$/
const RESEARCH_HEAD_LINE_RE = /^\[W\d+\] (.+)$/
const DOI_RE = /\b10\.\d{4,9}\/[^\s"<>]+/i
const YEAR_PAREN_RE = /\((?:19|20)\d{2}[a-z]?[^)]*\)|\(n\.d\.\)/i

function doiOf(text: string): string | undefined {
  const m = DOI_RE.exec(text || '')
  return m ? m[0].replace(/[.,;:)\]]+$/, '').toLowerCase() : undefined
}

function sourceHead(bodyLines: string[]): string {
  return bodyLines
    .filter((l) => !/^\[\[page \d+\]\]$/.test(l.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SOURCE_HEAD_CHARS)
}

function titleKey(t: string): string {
  return referenceTokens(t).join(' ')
}

/**
 * The sources a writer was sent, read back from the material block it was given: course sources
 * by their `[Source N | kind] Title` head lines (course-first package and the click-navigation
 * lookup use the same shape) and retrieved research records by their `[W1] Title — Publisher,
 * Year` + `Cite as:` lines (portal/writing/outside-research.ts buildResearchBlock). Sources listed in
 * `listed` (the manifest) but not found in the block are added by title only. Pure.
 */
export function sentSourcesFromBlock(block: string, listed: Array<{ title: string; sourceKind: string }> = []): SentSource[] {
  const out: SentSource[] = []
  let course: { title: string; kind: string; body: string[] } | null = null
  let record: SentSource | null = null
  const closeCourse = (c: { title: string; kind: string; body: string[] } | null): void => {
    // The student's own study notes are not a course source a reference can be checked against
    if (!c || c.kind === STUDENT_NOTES_SOURCE_KIND) return
    out.push({ title: c.title, kind: c.kind, origin: 'course', ...(HEAD_IDENTITY_KINDS.has(c.kind) ? { head: sourceHead(c.body) } : {}) })
  }
  for (const raw of (block || '').split('\n')) {
    const line = raw.trimEnd()
    const s = SOURCE_HEAD_LINE_RE.exec(line)
    if (s) {
      closeCourse(course)
      record = null
      course = { kind: s[1].trim().toLowerCase(), title: s[2].trim(), body: [] }
      continue
    }
    const w = course ? null : RESEARCH_HEAD_LINE_RE.exec(line)
    if (w) {
      // "[W1] Title — Publisher, Year": the title is what comes before the last " — "
      const at = w[1].lastIndexOf(' — ')
      const tail = at > 0 ? w[1].slice(at + 3) : ''
      const year = /,\s*((?:19|20)\d{2}|n\.d\.)\s*$/.exec(tail)
      record = {
        title: (at > 0 ? w[1].slice(0, at) : w[1]).trim(),
        kind: 'research',
        origin: 'research',
        authors: (year ? tail.slice(0, year.index) : tail).trim(),
        ...(year ? { year: year[1] } : {})
      }
      out.push(record)
      continue
    }
    if (/^<\/?course_materials\b/i.test(line.trim())) {
      closeCourse(course)
      course = null
      record = null
      continue
    }
    if (record && /^Cite as:\s*/i.test(line)) {
      const citation = line.replace(/^Cite as:\s*/i, '')
      const at = citation.search(YEAR_PAREN_RE)
      if (at > 0) record.authors = `${record.authors || ''} ${citation.slice(0, at)}`.trim()
      const doi = doiOf(citation)
      if (doi) record.doi = doi
      continue
    }
    if (course) course.body.push(line)
  }
  closeCourse(course)
  const seen = new Set(out.map((x) => titleKey(x.title)))
  for (const l of listed) {
    const key = titleKey(l.title || '')
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ title: l.title, kind: (l.sourceKind || '').toLowerCase(), origin: l.sourceKind === 'web-article' ? 'research' : 'course' })
  }
  return out
}

/** Significant words of a reference's title (APA "Author (Year). Title.", MLA quoted, "Author. Title."). */
function referenceTitleWords(cite: string, authors: string[]): string[] {
  let segment = ''
  const apa = cite.match(/\((?:19|20)\d{2}[a-z]?\)\.?\s*(.+)/)
  if (apa) {
    segment = apa[1].split(/\.\s|\s\[/)[0]
  } else {
    const quoted = cite.match(/[“"‘]([^“”"’]{4,})[”"’]|\s'([^']{4,})'/)
    segment = quoted ? quoted[1] || quoted[2] || '' : cite.split(/\.\s/).slice(1, 2).join(' ')
  }
  const significant = (w: string): boolean => w.length >= 3 && !CITATION_TITLE_STOPWORDS.has(w) && !/^(?:19|20)\d{2}$/.test(w)
  let words = [...new Set(referenceTokens(segment).filter(significant))]
  if (words.length < 2) {
    const authorSet = new Set(authors)
    words = [...new Set(referenceTokens(cite).filter((w) => significant(w) && !authorSet.has(w) && !REFERENCE_NAME_STOPWORDS.has(w) && !/^\d+$/.test(w)))]
  }
  return words
}

/** Most distinct `words` found inside any run of `span` consecutive `tokens` (a title is printed as a phrase). */
function phraseHits(words: string[], tokens: string[], span: number): number {
  const want = new Set(words)
  const hits: Array<{ idx: number; word: string }> = []
  tokens.forEach((w, idx) => {
    if (want.has(w)) hits.push({ idx, word: w })
  })
  const counts = new Map<string, number>()
  let best = 0
  let left = 0
  for (let right = 0; right < hits.length; right++) {
    counts.set(hits[right].word, (counts.get(hits[right].word) || 0) + 1)
    while (hits[right].idx - hits[left].idx + 1 > span) {
      const c = (counts.get(hits[left].word) || 0) - 1
      if (c <= 0) counts.delete(hits[left].word)
      else counts.set(hits[left].word, c)
      left++
    }
    best = Math.max(best, counts.size)
  }
  return best
}

export type ReferenceOutcome = 'verified' | 'title-mismatch' | 'no-sent-source'

export interface ReferenceVerdict {
  citation: string
  outcome: ReferenceOutcome
  /** The sent source it matched (verified) or seems to cite (title-mismatch). */
  source?: string
}

/** Share of a reference's title words that must be a sent source's own when its author is too. */
export const REFERENCE_TITLE_SHARE_WITH_AUTHOR = 0.6
/** Share needed when the reference names no author: the title alone carries the identity. */
export const REFERENCE_TITLE_SHARE_NO_AUTHOR = 0.8
/** Share of a source's own listed title a reference must carry to cite that course document by name. */
export const REFERENCE_OWN_TITLE_SHARE = 0.85

/**
 * One reference against one sent source. The rule, in order:
 *  1. DOI: the reference carries the DOI of a retrieved record → verified.
 *  2. The source's own listed title: it has 3+ distinctive words and 85%+ of them are in the
 *     reference, and none of the reference's author words is in that title → verified (a course
 *     document cited by its own name: "Course Syllabus, HIST 210"; a record cited by its exact
 *     title). When the listing itself carries the reference's author ("Title – Author"), rule 3
 *     decides instead, so a partial title plus the author's name cannot pass on the listing alone —
 *     unless the reference has no author and puts the title in the author's place.
 *  2b. Nothing stands in the title's place at all ("ECON 210 Syllabus. (2026)."): the words before
 *     the year are the title; 3+ of them and 80%+ as a phrase in the source's listed title → verified.
 *  3. The reference's author occurs in the source's identity (its title, its head, the record's
 *     authors/publisher): at least half of its author words, and at least one (the surnames of the
 *     persons, the words of an organisation's name; initials and "et al." are not author words)
 *     AND at least max(min(2, n), ⌈60% of n⌉) of the reference's n
 *     significant title words occur as a phrase — within n + 3 consecutive words — in the source's
 *     title or in its head → verified.
 *  4. The reference names no author, has 2+ title words, and at least max(2, ⌈80% of n⌉) of them
 *     occur as such a phrase in the source's title or head → verified.
 * Otherwise, when rule 3's author condition held but its title condition did not, the outcome is
 * `title-mismatch` (the title does not match the source it seems to cite); else no match.
 */
function matchReference(
  ref: { authors: string[]; authorSlot: Set<string>; title: string[]; doi?: string; tokens: Set<string> },
  src: SentSource
): ReferenceOutcome | null {
  if (ref.doi && src.doi && ref.doi === src.doi) return 'verified'
  const titleTokens = referenceTokens(src.title)
  const headTokens = src.head && HEAD_IDENTITY_KINDS.has(src.kind) ? referenceTokens(src.head) : []
  const recordTokens = src.authors ? referenceTokens(src.authors) : []
  const identity = new Set([...titleTokens, ...headTokens, ...recordTokens])
  const ownTitle = [
    ...new Set(titleTokens.filter((w) => w.length >= 2 && !SOURCE_TITLE_NOISE.has(w) && !/^(?:19|20)\d{2}$/.test(w) && !REFERENCE_NAME_STOPWORDS.has(w)))
  ]
  const ownShare = (words: Set<string>): number => ownTitle.filter((w) => words.has(w)).length / ownTitle.length
  const authorInListing = ref.authors.some((a) => ownTitle.includes(a))
  // A reference with no author puts the title where the author goes ("Title. (2023). Publisher.")
  // Every word written there counts, numbers too: a course document's name is often mostly numbers
  // ("ECON 210 Syllabus 2026", "Module 4 Slides")
  const titleInAuthorSlot = ownTitle.length > 0 && ownShare(ref.authorSlot) >= REFERENCE_OWN_TITLE_SHARE
  if (ownTitle.length >= 3 && (!authorInListing || titleInAuthorSlot) && ownShare(ref.tokens) >= REFERENCE_OWN_TITLE_SHARE) {
    return 'verified'
  }
  const n = ref.title.length
  // A person is one surname; an organisation as author is several words ("Self-Employed Women's
  // Association"), half of which must be there so one common word ("women") is not an author match
  const authorHit = ref.authors.length > 0 && ref.authors.filter((a) => identity.has(a)).length >= Math.max(1, Math.ceil(ref.authors.length * 0.5))
  if (n > 0) {
    const span = n + 3
    const hits = Math.max(phraseHits(ref.title, titleTokens, span), phraseHits(ref.title, headTokens, span))
    if (authorHit && hits >= Math.max(Math.min(2, n), Math.ceil(n * REFERENCE_TITLE_SHARE_WITH_AUTHOR))) return 'verified'
    if (ref.authors.length === 0 && n >= 2 && hits >= Math.max(2, Math.ceil(n * REFERENCE_TITLE_SHARE_NO_AUTHOR))) return 'verified'
  } else {
    // Nothing stands in the title's place: the words before the year are the title ("ECON 210
    // Syllabus. (2026)."), held to rule 4 against the source's listed title only
    const slot = [...ref.authorSlot].filter((w) => w.length >= 2 && !REFERENCE_NAME_STOPWORDS.has(w) && !/^(?:19|20)\d{2}$/.test(w))
    if (slot.length >= 3 && phraseHits(slot, titleTokens, slot.length + 3) >= Math.max(2, Math.ceil(slot.length * REFERENCE_TITLE_SHARE_NO_AUTHOR))) {
      return 'verified'
    }
  }
  // No title apart from the author's place: nothing to call a mismatch
  return authorHit && n > 0 ? 'title-mismatch' : null
}

/**
 * Each reference's outcome against the sources that were actually sent to the writer (pure):
 * `verified` when it matches one (matchReference), `title-mismatch` when its author matches a sent
 * source but its title does not, `no-sent-source` otherwise. A name or title found only inside a
 * source's body never counts.
 */
export function checkReferences(citations: string[], sources: SentSource[]): ReferenceVerdict[] {
  return citations.map((citation) => {
    const authors = citationAuthorTokens(citation)
    const ref = {
      authors,
      authorSlot: new Set(referenceTokens(citationAuthorSegment(citation))),
      title: referenceTitleWords(citation, authors),
      doi: doiOf(citation),
      tokens: new Set(referenceTokens(citation))
    }
    let mismatch: string | undefined
    for (const src of sources) {
      const outcome = matchReference(ref, src)
      if (outcome === 'verified') return { citation, outcome, source: src.title }
      if (outcome === 'title-mismatch' && mismatch === undefined) mismatch = src.title
    }
    return mismatch !== undefined ? { citation, outcome: 'title-mismatch', source: mismatch } : { citation, outcome: 'no-sent-source' }
  })
}

/** What the writer was sent, for the reference check. */
export interface ReferenceEvidence {
  /** Instructions and other text; used only to tell whether references are required. */
  texts: string[]
  /** Titles of the course sources the writer was given (the manifest). */
  sourceTitles: string[]
  /** Course material the writer was given; cited when the work requires references but none remain */
  courseSources?: Array<{ title: string; sourceKind: string }>
  courseName?: string
  /** The material block the writer was given (course sources and retrieved research records). */
  courseContextBlock?: string
  /** Sent sources given directly (tests); otherwise read from `courseContextBlock`. */
  sentSources?: SentSource[]
  /**
   * References an earlier check already matched to a sent source (a Refine of a finished
   * deliverable, where the material may not be given again): kept as verified, not judged anew.
   */
  alreadyVerified?: string[]
}

function sentSourcesOf(evidence: ReferenceEvidence): SentSource[] {
  if (evidence.sentSources) return evidence.sentSources
  return sentSourcesFromBlock(evidence.courseContextBlock || '', [
    ...(evidence.courseSources || []),
    ...(evidence.sourceTitles || []).map((title) => ({ title, sourceKind: '' }))
  ])
}

/**
 * Splits references into those that match a source sent to the writer and those that do not
 * (`unverified` = title mismatches + no sent source, in input order). Universal: any citation
 * style, any platform, because it compares a reference with each sent source's own identity.
 */
export function verifyCitationsAgainstEvidence(
  citations: string[],
  evidence: ReferenceEvidence
): {
  verified: string[]
  unverified: string[]
  titleMismatch: Array<{ citation: string; source: string }>
  noSentSource: string[]
  verdicts: ReferenceVerdict[]
} {
  const kept = new Set(evidence.alreadyVerified || [])
  const fresh = citations.filter((c) => !kept.has(c))
  const judged = new Map(checkReferences(fresh, fresh.length > 0 ? sentSourcesOf(evidence) : []).map((v) => [v.citation, v]))
  const verdicts = citations.map((c): ReferenceVerdict => judged.get(c) ?? { citation: c, outcome: 'verified' })
  return {
    verified: verdicts.filter((v) => v.outcome === 'verified').map((v) => v.citation),
    unverified: verdicts.filter((v) => v.outcome !== 'verified').map((v) => v.citation),
    titleMismatch: verdicts.filter((v) => v.outcome === 'title-mismatch').map((v) => ({ citation: v.citation, source: v.source || '' })),
    noSentSource: verdicts.filter((v) => v.outcome === 'no-sent-source').map((v) => v.citation),
    verdicts
  }
}

export const UNVERIFIED_SOURCES_STEP_PREFIX = 'Look up and confirm these outside sources before citing them'
export const TITLE_MISMATCH_STEP_PREFIX = 'Fix these references before you use them'

const quoteCitation = (c: string): string => `“${c.length > 160 ? `${c.slice(0, 157)}…` : c}”`

/**
 * Applies the reference check to a finished blueprint: only references that match a sent source
 * stay in the References slide/section; the rest move to the student's review steps (one step for
 * references that match no sent source, one for references whose title is not the one the course
 * gives for that author), so nothing unconfirmed is submitted as if it were real. What was moved
 * is kept on the blueprint (`referenceCheck`) so a later re-check (Refine, coverage repair) still
 * lists and counts it.
 */
export function applyReferenceCheck(blueprint: DeliverableBlueprint, evidence: ReferenceEvidence): DeliverableBlueprint {
  let checked = blueprint
  const prior = blueprint.referenceCheck
  const titleMismatch = [...(prior?.titleMismatch ?? [])]
  const noSentSource = [...(prior?.noSentSource ?? [])]
  if (blueprint.citations.length > 0) {
    const r = verifyCitationsAgainstEvidence(blueprint.citations, evidence)
    for (const m of r.titleMismatch) if (!titleMismatch.some((x) => x.citation === m.citation)) titleMismatch.push(m)
    for (const c of r.noSentSource) if (!noSentSource.includes(c)) noSentSource.push(c)
    checked = { ...blueprint, citations: r.verified }
  }
  if (titleMismatch.length > 0 || noSentSource.length > 0) {
    const steps = checked.humanStepsRemaining.filter((s) => !s.startsWith(UNVERIFIED_SOURCES_STEP_PREFIX) && !s.startsWith(TITLE_MISMATCH_STEP_PREFIX))
    const added: string[] = []
    if (noSentSource.length > 0) {
      added.push(`${UNVERIFIED_SOURCES_STEP_PREFIX} — they weren't in your course materials, so they were left off the References: ${noSentSource.map(quoteCitation).join('; ')}`)
    }
    if (titleMismatch.length > 0) {
      added.push(
        `${TITLE_MISMATCH_STEP_PREFIX} — the author is in your course materials but the title is not the one given there, so they were left off the References: ${titleMismatch
          .map((m) => `${quoteCitation(m.citation)}${m.source ? ` (your course has “${m.source.length > 100 ? `${m.source.slice(0, 97)}…` : m.source}”)` : ''}`)
          .join('; ')}`
      )
    }
    checked = { ...checked, humanStepsRemaining: [...added, ...steps] }
  }
  if (checked.citations.length === 0 && evidence.courseSources?.length && referencesRequired(evidence.texts.join('\n'))) {
    const fromCourse = courseMaterialCitations(checked, evidence.courseSources, evidence.courseName || '')
    if (fromCourse.length > 0) checked = { ...checked, citations: fromCourse }
  }
  return { ...checked, referenceCheck: { verified: checked.citations.length, titleMismatch, noSentSource } }
}

/** The instructions ask for a reference list / citations (any common wording). Pure. */
const REFERENCES_REQUIRED_RE =
  /\breferences?\s+(?:slide|page|list|section)\b|\bworks\s+cited\b|\bbibliograph|\b(?:cite|citing|citations?)\b[^.\n]{0,80}\b(?:sources?|apa|mla|chicago|format|style)\b|\blist(?:ing)?\s+(?:all\s+)?(?:of\s+)?(?:your\s+|the\s+)?sources\b|\b(?:apa|mla)\s+(?:format|style|citations?)\b/i
export function referencesRequired(text: string): boolean {
  return REFERENCES_REQUIRED_RE.test(text || '')
}

const COURSE_SOURCE_LABEL: Record<string, string> = {
  slides: 'Lecture slides',
  lecture: 'Lecture',
  transcript: 'Lecture video transcript',
  reading: 'Course reading',
  page: 'Course page',
  'local-file': 'Course file'
}

/**
 * Reference entries for course material the work visibly draws on: lecture/reading sources (not
 * instructions, rubrics or to-do lists) at least two of whose distinctive title words, or whose
 * week/unit, appear in the deliverable's text. Never a source the work doesn't use. Pure.
 */
export function courseMaterialCitations(
  bp: Pick<DeliverableBlueprint, 'slides' | 'sections' | 'title' | 'subtitle'>,
  courseSources: Array<{ title: string; sourceKind: string }>,
  courseName: string
): string[] {
  const body = JSON.stringify({ t: bp.title, s: bp.subtitle, slides: bp.slides, sections: bp.sections }).toLowerCase()
  const out: string[] = []
  for (const src of courseSources) {
    if (out.length >= 6) break
    if (!COURSE_SOURCE_LABEL[src.sourceKind] || isAdministrativeSource(src)) continue
    const title = src.title.replace(/\s+/g, ' ').trim()
    const words = [...new Set(title.toLowerCase().match(/[a-z]{5,}/g) || [])].filter(
      (w) => !/^(lecture|slides?|video|reading|chapter|module|notes|introduction|course)$/.test(w)
    )
    const hits = words.filter((w) => body.includes(w)).length
    const unit = unitNumberOf(title)
    const unitNamed = unit !== null && new RegExp(`\\b(?:week|unit|module|chapter|lecture)\\s*${unit}\\b`).test(body)
    if (hits >= Math.min(2, words.length) && (hits > 0 || unitNamed)) {
      out.push(`${title}. ${COURSE_SOURCE_LABEL[src.sourceKind]}${courseName ? `, ${courseName}` : ''}.`)
    }
  }
  return out
}

function isCraftPolishEligible(writingVoice?: WritingVoiceProfile): boolean {
  if (isEvalMode() || isMockSolverEnabled()) return false
  if (writingVoice) {
    const legacyEnabled = (writingVoice as WritingVoiceProfile & { enabled?: boolean }).enabled
    if (legacyEnabled === false || writingVoice.strength === 'off') return false
  }
  return true
}

/**
 * Runs a single fast craft + voice-fidelity polish pass across all academic paper sections,
 * preserving exact section headings and paragraph structure with lossless fallback.
 * Works both with explicit `My Voice` samples AND on Day-1 zero-sample installs (only firing
 * when the local zero-token linter, grounding audit, or voice-distance gate flags an issue).
 */
async function polishPaperSectionsWithVoice(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  sections: DeliverableSectionSpec[]
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
}): Promise<DeliverableSectionSpec[]> {
  const { sections, writingVoice, signal } = params
  if (sections.length === 0 || signal.aborted || !isCraftPolishEligible(writingVoice)) {
    return sections
  }

  const serialized = sections
    .map((sec) => `## ${sec.heading}\n\n${sec.paragraphs.join('\n\n')}`)
    .join('\n\n')

  // Global zero-token craft + grounding + 6-signal statistical prose + voice fidelity gate:
  // Skip extra polish call when the draft already clears all bars cleanly.
  const lint = lintAcademicProse(serialized)
  const grounding = auditBodyGrounding({
    bodyText: serialized,
    courseMaterials: params.courseContextBlock
  })
  const beforeMetrics = analyzeProseMetrics(serialized, 'paper', {
    courseTerms: grounding.matchedCourseTerms
  })
  const voiceSamples = writingVoice?.samples.map((s) => s.response) ?? []
  const voiceScore = computeVoiceFidelityScore(serialized, voiceSamples)
  const shouldPolish =
    !beforeMetrics.passing ||
    lint.needsPolish ||
    grounding.needsGroundingRepair ||
    (voiceSamples.length > 0 && voiceScore < 76)
  if (!shouldPolish) {
    return sections
  }

  const metricDirective = buildMetricPolishInstruction(beforeMetrics)
  const craftFixes = [
    ...lint.feedback,
    ...(grounding.repairHint ? [grounding.repairHint] : [])
  ]
  const lintGuidance = [
    metricDirective ? `\n${metricDirective}` : '',
    craftFixes.length > 0
      ? `\nLocal craft & grounding fixes to apply in this same pass:\n${craftFixes.map((f) => `- ${f}`).join('\n')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n')

  try {
    const polished = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: serialized,
      promptContext: `${params.promptContext}${lintGuidance}\nKeep every "## Heading" line verbatim and keep the exact same ${sections.length} sections.`,
      writingVoice,
      allowBaselineFallback: true,
      courseContextBlock: params.courseContextBlock,
      kind: 'paper',
      signal
    })

    if (!polished || polished === serialized) return sections

    // Rollback guard: only keep the polished text when objective statistical metrics do not regress
    const afterMetrics = analyzeProseMetrics(polished, 'paper', {
      courseTerms: grounding.matchedCourseTerms
    })
    if (!shouldKeepMetricPolish(beforeMetrics, afterMetrics)) {
      return sections
    }

    const blocks = polished
      .split(/\n(?=##\s+)/)
      .map((b) => b.trim())
      .filter(Boolean)
    if (blocks.length !== sections.length) return sections

    const rebuilt: DeliverableSectionSpec[] = []
    for (let i = 0; i < sections.length; i++) {
      const lines = blocks[i].split(/\n+/)
      const bodyLines = lines[0]?.startsWith('## ') ? lines.slice(1) : lines
      const paragraphs = bodyLines
        .join('\n\n')
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
      if (paragraphs.length === 0) return sections
      rebuilt.push({ heading: sections[i].heading, paragraphs })
    }
    return rebuilt
  } catch {
    return sections
  }
}

/**
 * Zero-token-gated statistical polish for slide speaker notes (`kind: 'script'`).
 * Runs `analyzeProseMetrics` locally (<15 ms); skips completely (0 extra LLM calls) whenever
 * the script already clears all 6 objective spoken-script bands, and rolls back cleanly if a
 * polish pass regresses the statistical score.
 */
async function polishSlideSpeakerNotesIfNeeded(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  slides: DeliverableSlideSpec[]
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
}): Promise<DeliverableSlideSpec[]> {
  const { slides, writingVoice, signal } = params
  if (slides.length === 0 || signal.aborted || !isCraftPolishEligible(writingVoice) || isMockSolverEnabled()) {
    return slides
  }

  const withNotes = slides
    .map((s, idx) => ({ idx, note: (s.speakerNotes || '').trim() }))
    .filter((entry) => entry.note.length > 0)
  if (withNotes.length === 0) return slides

  const serialized = withNotes.map((e) => `## Slide ${e.idx + 1}\n\n${e.note}`).join('\n\n')
  const beforeMetrics = analyzeProseMetrics(serialized, 'script')
  if (beforeMetrics.passing) return slides

  const directive = buildMetricPolishInstruction(beforeMetrics)
  if (!directive) return slides

  try {
    const polished = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: serialized,
      promptContext: `${params.promptContext}\n${directive}\nKeep every "## Slide N" header verbatim and keep the exact same ${withNotes.length} slide speaker notes.`,
      writingVoice,
      allowBaselineFallback: true,
      courseContextBlock: params.courseContextBlock,
      kind: 'script',
      signal
    })
    if (!polished || polished === serialized) return slides

    const afterMetrics = analyzeProseMetrics(polished, 'script')
    if (!shouldKeepMetricPolish(beforeMetrics, afterMetrics)) return slides

    const blocks = polished
      .split(/\n(?=##\s+Slide\s+\d+)/i)
      .map((b) => b.trim())
      .filter(Boolean)
    if (blocks.length !== withNotes.length) return slides

    const updated = slides.map((s) => ({ ...s }))
    for (let i = 0; i < withNotes.length; i++) {
      const body = blocks[i].replace(/^##\s+Slide\s+\d+\s*/i, '').trim()
      if (!body) return slides
      updated[withNotes[i].idx].speakerNotes = body
    }
    return updated
  } catch {
    return slides
  }
}

/**
 * Prompt caps — exceeding them is reported as a bucket-A (context) finding. Course material is
 * selected and sized before it gets here (course-source.ts COURSE_PACKAGE_CHAR_BUDGET, measured
 * against the free key's limits), so the writer sends the whole package and does not cut it again.
 */
const COURSE_MATERIALS_PROMPT_CHARS = COURSE_PACKAGE_CHAR_BUDGET + 4_000
const ASSIGNMENT_PAGE_PROMPT_CHARS = 14_000

function buildCourseMaterialsPromptBlock(
  courseContextBlock?: string,
  courseSources?: Array<{ title: string; sourceKind: string }>
): string {
  const trimmed = (courseContextBlock || '').trim()
  if (!trimmed) return ''
  const manifest =
    courseSources && courseSources.length > 0
      ? `Indexed Course Sources: ${courseSources
          .map((s) => `${s.title} (${s.sourceKind})`)
          .slice(0, 12)
          .join('; ')}\n`
      : ''
  return `<course_materials>\n${manifest}${trimmed.slice(0, COURSE_MATERIALS_PROMPT_CHARS)}\n</course_materials>`
}

function buildDefaultHumanSteps(detection: DeliverableDetectionResult): string[] {
  if (detection.kind === 'study-guide') {
    return [
      'Review the generated Study Guide & Formulas (.docx) and Quick-Review Cues (.md).',
      'Launch and complete the proctored/in-person exam personally (AutoFill Desk left the exam page untouched).'
    ]
  }
  if (detection.kind === 'video-script') {
    return [
      'Click "Load in Teleprompter" to rehearse your timed Teleprompter Script (.md).',
      'Record your video/audio response using the Talking-Points Sheet (.docx) as reference.',
      'Upload the final recording on the assignment submission page.'
    ]
  }
  return [
    'Review the generated files in your AutoFill Deliverables folder.',
    ...(detection.requiresRecording
      ? ['Record your presentation using the included Teleprompter Speaker Script.']
      : []),
    'Upload the final file on the assignment submission page.'
  ]
}

const SUBSTANCE_RULES_SHARED = `SUBSTANCE & ANTI-FABRICATION STANDARDS (this is what makes the deliverable beat a generic chatbot answer):
- Anchor the ENTIRE deliverable on a SPECIFIC, concrete, real-world case study / country / community / organization. Take it from <course_materials> and <student_topic_angle> FIRST — the student's own class readings, rubric, and assignment instructions decide the case, frameworks, and terminology. Only if they name or imply none, choose a well-documented real case that fits the assignment prompt's own framing. NEVER use a vague nameless "rural communities" or "various stakeholders".
- Use the course's own frameworks, required components, and vocabulary from <course_materials> wherever they exist, and make it evident the work was built from this specific class.
- Every bullet and paragraph must carry a concrete mechanism, named actor, date, or figure. BAN vague filler such as "current research reveals significant gaps", "various factors", "stakeholders play an important role", "it is important to note".
- NEVER invent statistics, percentages, currency amounts, report titles, or publication details. Every number must come from <course_materials> or be a widely documented figure you are certain is real, cited to its true original source. If you are not certain a figure is real, make the point qualitatively instead — a fabricated number is worse than no number.
- Only cite real, nameable sources. NEVER fabricate placeholder citations like "Course Readings and Lecture Notes" or "Class Lecture Notes"; cite a course document ONLY if it actually appears in <course_materials>. Never list the same source twice.
- Never credit a claim to a source in the text ("state data shows", "as Chapter 3 explains", "a 2023 report found") unless that source is in <course_materials> or in "citations"; every source the text names must appear in "citations".
- When you apply a theory or model (a market structure, elasticity, a multiplier, an exchange-rate or policy effect), keep every claim consistent with that model's standard definition and reason out the DIRECTION of each effect step by step (who pays more or less, who gains, why). Never mix in features of a different model.
- When the instructions ask for several parts (positive AND negative effects; direct, indirect AND induced effects; an overall verdict), answer each part explicitly and label it with the instructions' own words. A softened or mitigated downside is not an upside, and an "overall assessment" states its verdict plainly.`

export async function generateDeliverableFromPage(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  course: string
  assignmentTitle: string
  detection: DeliverableDetectionResult
  snapshot: DomPageSnapshot
  writingVoice?: WritingVoiceProfile
  userContext?: string
  courseContextBlock?: string
  courseSources?: Array<{ title: string; sourceKind: string }>
  topicHint?: string
  /** `<assignment_requirements>` checklist from spec-coverage.ts (steers the writer; optional). */
  requirementsChecklist?: string
  /** The format the instructions state (spec-coverage.ts `SpecPlan.statedFormat`); absent = today's defaults. */
  statedFormat?: StatedFormat | null
  signal: AbortSignal
  baseDir?: string
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
  /** Local fake model endpoint (tests only). */
  endpointOverride?: LlmJsonRequest['endpointOverride']
}): Promise<PortalDeliverableSummary> {
  const {
    apiKey,
    backupApiKey,
    model,
    course,
    assignmentTitle,
    detection,
    snapshot,
    writingVoice,
    userContext,
    courseContextBlock,
    courseSources,
    topicHint,
    requirementsChecklist,
    statedFormat,
    signal,
    baseDir,
    onRateLimitWait,
    endpointOverride
  } = params

  const voiceContextText = `${assignmentTitle}\n${topicHint || ''}\n${snapshot.documentText.slice(0, 3500)}`
  const explicitVoiceBlock = writingVoice ? buildWritingVoiceBlock(writingVoice, voiceContextText).block : ''
  const voiceBlock =
    explicitVoiceBlock ||
    (writingVoice?.strength !== 'off'
      ? buildBaselineHumanVoiceBlock({
          register: detectWritingRegister(voiceContextText),
          seed: writingVoice?.baselineSeed,
          avoidWords: writingVoice?.avoidWords,
          customNotes: writingVoice?.customNotes,
          preferences: writingVoice?.preferences,
          learnedBiases: writingVoice?.learnedBiases
        })
      : '')
  const studentAngle = synthesizeStudentAngle({
    course,
    title: assignmentTitle,
    taskType: detection.kind,
    voiceProfile: writingVoice
  })
  const studentAngleBlock = formatStudentAngleBlock(studentAngle)
  const genreBlock = formatGenreBlueprintBlock(
    selectGenreBlueprint(course, assignmentTitle, snapshot.documentText, detection.kind)
  )
  const topicAngleBlock = topicHint?.trim()
    ? `<student_topic_angle>\n${topicHint.trim()}\n</student_topic_angle>`
    : ''
  const courseMaterialsBlock = buildCourseMaterialsPromptBlock(courseContextBlock, courseSources)
  // Bucket A: anything the model is denied because the prompt caps it (see output-integrity.ts)
  const contextFindings: IntegrityFinding[] = []
  if (snapshot.documentText.length > ASSIGNMENT_PAGE_PROMPT_CHARS) {
    contextFindings.push({
      bucket: 'A',
      where: 'prompt · assignment page',
      problem: 'truncated-input',
      sample: `assignment page cut to ${ASSIGNMENT_PAGE_PROMPT_CHARS.toLocaleString()} of ${snapshot.documentText.length.toLocaleString()} chars`
    })
  }
  if ((courseContextBlock || '').trim().length > COURSE_MATERIALS_PROMPT_CHARS) {
    contextFindings.push({
      bucket: 'A',
      where: 'prompt · course materials',
      problem: 'truncated-input',
      sample: `course material cut to ${COURSE_MATERIALS_PROMPT_CHARS.toLocaleString()} of ${(courseContextBlock || '').trim().length.toLocaleString()} chars`
    })
  }

  // What the writer was sent: each reference must match one of these sources (applyReferenceCheck).
  // `texts` only decide whether the work requires a reference list.
  const referenceEvidence: ReferenceEvidence = {
    texts: [snapshot.documentText, userContext || '', topicHint || '', courseContextBlock || ''],
    sourceTitles: (courseSources || []).map((s) => s.title),
    courseSources,
    courseName: course,
    courseContextBlock
  }

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
  const geminiCascade = ['gemini-3.5-flash', model, 'gemini-3.5-flash-lite'].filter(
    (m, i, arr): m is string => Boolean(m) && arr.indexOf(m) === i
  )

  const callDeliverableStage = async (
    systemInstruction: string,
    promptText: string,
    geminiSchema: Schema,
    maxOutputTokens = 14_000,
    cacheableContext?: string
  ): Promise<Record<string, unknown>> => {
    const MAX_WAITS = MAX_RATE_LIMIT_WAITS
    let rateLimitWaits = 0
    let overloadAttempts = 0
    while (true) {
      const activeGeminiModel = geminiCascade[Math.min(overloadAttempts, geminiCascade.length - 1)]
      try {
        const res = await generateStructuredJson({
          apiKey,
          backupApiKey,
          tier: 'deep',
          taskRole: 'deliverable',
          geminiModelOverride: isGeminiPrimary ? activeGeminiModel : undefined,
          systemInstruction,
          ...(cacheableContext && cacheableContext.trim() ? { cacheableContext } : {}),
          promptText,
          geminiSchema,
          thinkingLevel: 'MEDIUM',
          maxOutputTokens,
          signal,
          endpointOverride
        })
        const { parsed } = parseSolverJsonWithRepair(res.text)
        return (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      } catch (error) {
        if (signal.aborted) throw error
        if (isRateLimitError(error) && rateLimitWaits < MAX_WAITS) {
          const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
          await waitWithCountdown(waitMs, signal, (sec) =>
            onRateLimitWait?.(sec, rateLimitWaits, MAX_WAITS)
          )
          if (signal.aborted) throw error
          continue
        }
        if (isTransientOverload(error) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
          overloadAttempts += 1
          // Busy model / dropped connection: show the same paused countdown as a rate limit
          await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), signal, (sec) =>
            onRateLimitWait?.(sec, overloadAttempts, MAX_TRANSIENT_RETRIES)
          )
          if (signal.aborted) throw error
          continue
        }
        throw error
      }
    }
  }

  const sharedContextBlocks = [
    `Course: ${course}`,
    `Assignment: ${assignmentTitle}`,
    `Deliverable Kind: ${detection.kind}${detection.requiresRecording ? ' (also requires student recording)' : ''}`,
    studentAngleBlock,
    topicAngleBlock,
    userContext?.trim() ? `<student_notes>\n${userContext.trim()}\n</student_notes>` : '',
    courseMaterialsBlock,
    voiceBlock,
    `<assignment_page_rubric>\n${snapshot.documentText.slice(0, ASSIGNMENT_PAGE_PROMPT_CHARS)}\n</assignment_page_rubric>`,
    requirementsChecklist?.trim() || '',
    buildStatedFormatBlock(statedFormat, detection.kind)
  ]
    .filter(Boolean)
    .join('\n\n')

  // G4: Lightweight cached evidence-anchored outline step (skipped in eval/mock mode; fails soft)
  const evidenceOutline = await buildEvidenceAnchoredOutline({
    apiKey,
    backupApiKey,
    course,
    assignmentTitle,
    kind: detection.kind,
    cacheableContext: sharedContextBlocks,
    signal
  })
  const outlineBlock = formatEvidenceOutlineBlock(evidenceOutline)

  const reqLineCount = (requirementsChecklist || '')
    .split('\n')
    .filter((l) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(l)).length
  const presentationPacing = computePresentationPacing({
    statedFormat,
    requirementCount: reqLineCount,
    pageText: `${snapshot.documentText}\n${requirementsChecklist || ''}`
  })
  const SLIDE_DESIGN_RULES = buildTaskSkillPack({
    kind: detection.kind,
    pacing: presentationPacing
  })

  const SUBSTANCE_RULES = SUBSTANCE_RULES_SHARED

  let blueprint: DeliverableBlueprint

  // Fast deterministic path for MOCK_SOLVER=1 tests
  if (isMockSolverEnabled()) {
    const mockObj = await callDeliverableStage(
      'You are the Academic Deliverable Builder inside AutoFill Desk. Return a complete JSON deliverable blueprint.',
      'Generate the complete JSON blueprint now.',
      DELIVERABLE_SCHEMA,
      12_000,
      sharedContextBlocks
    )
    const slides = Array.isArray(mockObj.slides)
      ? mockObj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const sections = Array.isArray(mockObj.sections)
      ? mockObj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    blueprint = {
      title:
        (typeof mockObj.title === 'string' && mockObj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof mockObj.subtitle === 'string' && mockObj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations(
        [
          Array.isArray(mockObj.citations)
            ? mockObj.citations.map((c) => String(c || '').trim()).filter(Boolean)
            : []
        ],
        courseSources
      ),
      humanStepsRemaining:
        Array.isArray(mockObj.humanStepsRemaining) && mockObj.humanStepsRemaining.length > 0
          ? mockObj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
    const checkedMock = applyReferenceCheck(withStatedFormat(blueprint, statedFormat), referenceEvidence)
    const mockGrounding: StoredGroundingSnapshot = {
      ...(courseContextBlock?.trim() ? { courseContextBlock: courseContextBlock.trim().slice(0, 64_000) } : {}),
      ...(courseSources?.length ? { courseSources: courseSources.map((s) => ({ title: s.title, sourceKind: s.sourceKind })) } : {}),
      ...(requirementsChecklist?.trim() || snapshot.documentText?.trim()
        ? {
            assignmentSpecBlock: [requirementsChecklist?.trim() || '', snapshot.documentText?.trim().slice(0, 10_000) || '']
              .filter(Boolean)
              .join('\n\n')
              .slice(0, 14_000)
          }
        : {})
    }
    const mockSummary = writeDeliverableFiles(checkedMock, course, baseDir, {
      contextFindings,
      assignmentTitle,
      groundingSnapshot: mockGrounding
    })
    return maybeAttachPdfDeliverable(checkedMock, mockSummary)
  }

  // Phase 3 Multi-Stage Grounded Generation for Mixed / Project deliverables
  if (detection.kind === 'mixed' || detection.kind === 'project') {
    // Stage 1: Dedicated Presentation Deck + Timed Teleprompter Script
    const stage1System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 1 of 2: Publication-Grade Presentation Deck & Timed Teleprompter Script).',
      'Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) deeply.',
      SLIDE_DESIGN_RULES,
      SUBSTANCE_RULES,
      '- Ground concepts, theories, and terminology directly in <course_materials> whenever provided, and honor <student_topic_angle> as the central thesis direction.',
      '- Match the natural voice inside <writing_voice> in spoken speakerNotes when provided.',
      '- Include credible academic/course citations and a 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage1Obj = await callDeliverableStage(
      stage1System,
      [
        outlineBlock,
        `Generate Stage 1 (${presentationPacing.minSlides}–${presentationPacing.maxSlides} focused content slides + ~${presentationPacing.wordsPerSlideMin}–${presentationPacing.wordsPerSlideMax} word natural speakerNotes per slide) as strict JSON now.`
      ]
        .filter(Boolean)
        .join('\n\n'),
      PRESENTATION_STAGE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    const deckTitle =
      (typeof stage1Obj.title === 'string' && stage1Obj.title.trim()) ||
      assignmentTitle ||
      'Assignment Deliverable'
    const deckSubtitle =
      (typeof stage1Obj.subtitle === 'string' && stage1Obj.subtitle.trim()) || course
    let slides = Array.isArray(stage1Obj.slides)
      ? stage1Obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const stage1Citations = Array.isArray(stage1Obj.citations)
      ? stage1Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []
    const humanSteps =
      Array.isArray(stage1Obj.humanStepsRemaining) && stage1Obj.humanStepsRemaining.length > 0
        ? stage1Obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
        : buildDefaultHumanSteps(detection)

    // Stage 2: Dedicated Full-Depth Academic Paper aligned to Stage 1 deck
    const slideOutlineSummary = slides
      .map((s, idx) => `${idx + 1}. ${s.heading}: ${s.bullets.slice(0, 3).join(' | ')}`)
      .join('\n')

    const stage2System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 2 of 2: Full-Depth Academic Paper).',
      'Write a cohesive, publication-grade university paper aligned with the Stage 1 presentation outline, the assignment rubric, <student_topic_angle>, and <course_materials>.',
      genreBlock,
      SUBSTANCE_RULES,
      'PAPER DEPTH STANDARDS:',
      '- Produce 5-7 thorough, logically progressing academic sections (e.g., Introduction & Central Thesis, Course/Theoretical Framework, Deep Empirical/Textual Analysis, Case/Comparative Synthesis, Counterarguments & Limitations, Conclusion & Implications).',
      '- Write 2-3 substantive, well-developed paragraphs per section (~90-150 words per paragraph) — complete analytical prose, NEVER thin bullet stubs.',
      '- Actively integrate specific theories, readings, concepts, and evidence from <course_materials> whenever provided, plus substantive counterarguments and concrete in-text citations.',
      '- Follow <writing_voice> stylometric targets cleanly (sentence-length variation, contraction rules, punctuation rules, banned-cliché list).',
      '- Return a full formatted "citations" array (APA/academic format).',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage2Prompt = [
      slideOutlineSummary
        ? `<stage1_presentation_outline>\nTitle: ${deckTitle}\nSubtitle: ${deckSubtitle}\n${slideOutlineSummary}\n</stage1_presentation_outline>`
        : '',
      'Generate Stage 2 (5-7 full-depth academic sections with 2-3 substantive paragraphs each + citations) as strict JSON now.'
    ]
      .filter(Boolean)
      .join('\n\n')

    const stage2Obj = await callDeliverableStage(
      stage2System,
      stage2Prompt,
      PAPER_STAGE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    let sections = Array.isArray(stage2Obj.sections)
      ? stage2Obj.sections
          .map(normalizeSectionSpec)
          .filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    const stage2Citations = Array.isArray(stage2Obj.citations)
      ? stage2Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []

    // Conditional zero-token-gated craft & voice polish (works even with 0 voice samples)
    if (slides.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
      slides = await polishSlideSpeakerNotesIfNeeded({
        apiKey,
        backupApiKey,
        model,
        slides,
        promptContext: `Course: ${course}\nPresentation: ${deckTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }
    if (sections.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${deckTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title: deckTitle,
      subtitle: deckSubtitle,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations([stage2Citations, stage1Citations], courseSources),
      humanStepsRemaining: humanSteps
    }
  } else {
    // Single-Artifact High-Depth Tailored Generation
    const kindInstructions: Record<Exclude<typeof detection.kind, 'mixed' | 'project'>, string> = {
      presentation: [
        'DELIVERABLE TARGET: Standalone Publication-Grade Presentation Deck & Timed Teleprompter Script.',
        SLIDE_DESIGN_RULES,
        '- You may leave "sections" as an empty array [] and invest full output depth into rich slides and natural speakerNotes per slide.'
      ].join('\n'),
      paper: [
        'DELIVERABLE TARGET: Standalone Full-Depth Academic Paper / Essay / Report.',
        buildTaskSkillPack({ kind: 'paper' }),
        genreBlock,
        '- Produce thorough, logically structured academic sections in "sections" with substantive paragraphs backed by specific course readings and formatted citations.',
        '- You may leave "slides" as an empty array [] and invest full output depth into rich academic prose.'
      ].join('\n'),
      'video-script': [
        'DELIVERABLE TARGET: Timed Spoken Video/Audio Teleprompter Script & Printable Talking-Points Sheet.',
        buildTaskSkillPack({ kind: 'video-script' }),
        '- Produce timed spoken segments in "slides" (crisp visual/delivery bullet cues and natural spoken words in "speakerNotes" ready to read aloud on a teleprompter).',
        '- Produce structured printable outline sections in "sections" covering delivery pacing, core evidence, and transitions.'
      ].join('\n'),
      'study-guide': [
        'DELIVERABLE TARGET: Comprehensive Proctored-Exam Study Guide, Formula Reference & Quick-Review Flash Cards.',
        buildTaskSkillPack({ kind: 'study-guide' }),
        '- Produce thorough exam-prep sections in "sections" covering core concepts, exact formulas, step-by-step worked examples, common exam traps, and a pre-exam readiness checklist.',
        '- Produce crisp flash-review cards in "slides" (varied layouts including comparison "table" where helpful, concise key takeaways, and compact spoken/HUD review cues in "speakerNotes").',
        '- NEVER attempt to answer or submit a proctored exam.'
      ].join('\n')
    }

    const singleSystem = [
      'You are the Academic Deliverable Builder inside AutoFill Desk. Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) carefully and produce a thorough, publication-grade deliverable blueprint as strict JSON.',
      kindInstructions[detection.kind],
      SUBSTANCE_RULES,
      '- Follow <writing_voice> stylometric targets cleanly whenever provided.',
      '- Include credible academic/course citations and a clear 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const obj = await callDeliverableStage(
      singleSystem,
      [outlineBlock, 'Generate the complete, high-depth JSON blueprint now.'].filter(Boolean).join('\n\n'),
      DELIVERABLE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    let slides = Array.isArray(obj.slides)
      ? obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    let sections = Array.isArray(obj.sections)
      ? obj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []

    if (
      detection.kind === 'presentation' &&
      slides.length > 0 &&
      isCraftPolishEligible(writingVoice) &&
      !signal.aborted
    ) {
      slides = await polishSlideSpeakerNotesIfNeeded({
        apiKey,
        backupApiKey,
        model,
        slides,
        promptContext: `Course: ${course}\nPresentation: ${assignmentTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    if (
      detection.kind === 'paper' &&
      sections.length > 0 &&
      isCraftPolishEligible(writingVoice) &&
      !signal.aborted
    ) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${assignmentTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title:
        (typeof obj.title === 'string' && obj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof obj.subtitle === 'string' && obj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations(
        [
          Array.isArray(obj.citations)
            ? obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
            : []
        ],
        courseSources
      ),
      humanStepsRemaining:
        Array.isArray(obj.humanStepsRemaining) && obj.humanStepsRemaining.length > 0
          ? obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
  }

  const finalBlueprint = applyReferenceCheck(withStatedFormat(blueprint, statedFormat), referenceEvidence)
  const persistedGrounding: StoredGroundingSnapshot = {
    ...(courseContextBlock?.trim() ? { courseContextBlock: courseContextBlock.trim().slice(0, 64_000) } : {}),
    ...(courseSources?.length ? { courseSources: courseSources.map((s) => ({ title: s.title, sourceKind: s.sourceKind })) } : {}),
    ...(requirementsChecklist?.trim() || snapshot.documentText?.trim()
      ? {
          assignmentSpecBlock: [requirementsChecklist?.trim() || '', snapshot.documentText?.trim().slice(0, 10_000) || '']
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 14_000)
        }
      : {})
  }
  const finalSummary = writeDeliverableFiles(finalBlueprint, course, baseDir, {
    contextFindings,
    assignmentTitle,
    groundingSnapshot: persistedGrounding
  })
  return maybeAttachPdfDeliverable(finalBlueprint, finalSummary, {
    course,
    themeId: studentAngle.visualAestheticFamily,
    visualLanguage: studentAngle.visualLanguage,
    contextFindings
  })
}

/**
 * Instant in-app refinement: re-generates an already-produced deliverable in place from a single
 * one-line student tweak (e.g. "make it shorter", "focus more on the ethics section"),
 * reusing the persisted `.blueprint.json` so grounded course material & rubric alignment are kept.
 * Overwrites the .pptx/.docx/.md files in the SAME folder — zero tab-switching, zero copy-paste.
 */
export async function refineDeliverableFromFeedback(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  folderPath: string
  course: string
  assignmentTitle: string
  refinementPrompt: string
  critiqueTags?: RefineCritiqueTag[]
  courseContextBlock?: string
  courseSources?: Array<{ title: string; sourceKind: string }>
  writingVoice?: WritingVoiceProfile
  /** When true (user-initiated Refine), saves `.undo-snapshot/` and enforces the regression guard. */
  saveUndoBackup?: boolean
  onReceipt?: (receipt: { changeReceipt: string; canUndo: boolean; guardNote?: string }) => void
  signal: AbortSignal
  onRateLimitWait?: (sec: number, idx: number, max: number) => void
}): Promise<PortalDeliverableSummary> {
  const {
    apiKey,
    backupApiKey,
    model,
    folderPath,
    course,
    assignmentTitle,
    refinementPrompt,
    critiqueTags,
    courseContextBlock,
    courseSources,
    writingVoice,
    saveUndoBackup,
    onReceipt,
    signal,
    onRateLimitWait
  } = params

  const stored = loadStoredBlueprint(folderPath)
  if (!stored) {
    throw new Error(
      'No saved blueprint was found for this deliverable, so it cannot be refined. Regenerate it first, then try Refine.'
    )
  }
  const existing = stored.blueprint
  const effectiveCourse = course || stored.courseName || ''
  const effectiveCourseContext = courseContextBlock || stored.groundingSnapshot?.courseContextBlock || ''
  const effectiveCourseSources =
    courseSources && courseSources.length > 0 ? courseSources : stored.groundingSnapshot?.courseSources
  const effectiveSpecBlock = stored.groundingSnapshot?.assignmentSpecBlock || ''

  const refineInstruction = String(refinementPrompt || '').trim()
  if (!refineInstruction) {
    const existingSummary = writeDeliverableFiles(existing, effectiveCourse, undefined, { exactFolderPath: folderPath })
    return maybeAttachPdfDeliverable(existing, existingSummary)
  }

  const courseMaterialsBlock = buildCourseMaterialsPromptBlock(effectiveCourseContext || undefined, effectiveCourseSources)
  const tagDirectivesBlock = buildTagAwareRefineDirectives(
    critiqueTags,
    countBlueprintTotalWords(existing),
    existing.slides.length,
    existing.sections.length
  )
  const specBlock = effectiveSpecBlock
    ? `<assignment_requirements>\n${effectiveSpecBlock}\n</assignment_requirements>`
    : ''
  const voiceContextText = `${assignmentTitle}\n${refineInstruction}`
  const explicitVoiceBlock = writingVoice ? buildWritingVoiceBlock(writingVoice, voiceContextText).block : ''
  const voiceBlock =
    explicitVoiceBlock ||
    (writingVoice?.strength !== 'off'
      ? buildBaselineHumanVoiceBlock({
          register: detectWritingRegister(voiceContextText),
          seed: writingVoice?.baselineSeed,
          avoidWords: writingVoice?.avoidWords,
          customNotes: writingVoice?.customNotes,
          preferences: writingVoice?.preferences,
          learnedBiases: writingVoice?.learnedBiases
        })
      : '')

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
  const geminiCascade = ['gemini-3.5-flash', model, 'gemini-3.5-flash-lite'].filter(
    (m, i, arr): m is string => Boolean(m) && arr.indexOf(m) === i
  )

  const systemInstruction = [
    'You are the Academic Deliverable Builder inside AutoFill Desk performing a TARGETED in-place REFINEMENT of an existing deliverable blueprint.',
    'Apply the <refinement_request> and any <targeted_fix_constraints> precisely while PRESERVING everything the student did not ask to change: keep the overall structure, rubric alignment, grounded course-material references, and citations intact unless the request explicitly asks to change them.',
    'Return the COMPLETE updated blueprint as strict JSON matching the schema (not a diff) — re-emit all slides and sections, with the requested edits applied.',
    SUBSTANCE_RULES_SHARED,
    '- Keep "speakerNotes" rich and conversational (~110-150 spoken words per slide). Keep each slide\'s "layout" and dynamic headings designer-grade and varied.',
    'Return strict JSON matching the schema.'
  ].join('\n')

  const promptText = [
    effectiveCourse ? `Course: ${effectiveCourse}` : '',
    `Assignment: ${assignmentTitle || existing.title}`,
    `Deliverable Kind: ${existing.kind}`,
    specBlock,
    courseMaterialsBlock,
    voiceBlock,
    // The instructions' stated length and counts still hold for the revised version ('' when none)
    buildStatedFormatBlock(existing.statedFormat, existing.kind),
    tagDirectivesBlock,
    `<current_blueprint>\n${JSON.stringify(
      {
        title: existing.title,
        subtitle: existing.subtitle,
        slides: existing.slides,
        sections: existing.sections,
        citations: existing.citations,
        humanStepsRemaining: existing.humanStepsRemaining
      },
      null,
      1
    ).slice(0, 48_000)}\n</current_blueprint>`,
    `<refinement_request>\n${refineInstruction.slice(0, 4_000)}\n</refinement_request>`,
    'Return the full refined JSON blueprint now.'
  ]
    .filter(Boolean)
    .join('\n\n')

  const MAX_WAITS = 3
  let rateLimitWaits = 0
  let overloadAttempts = 0
  let refined: Record<string, unknown> = {}
  while (true) {
    const activeGeminiModel = geminiCascade[Math.min(overloadAttempts, geminiCascade.length - 1)]
    try {
      const res = await generateStructuredJson({
        apiKey,
        backupApiKey,
        tier: 'deep',
        taskRole: 'deliverable',
        geminiModelOverride: isGeminiPrimary ? activeGeminiModel : undefined,
        systemInstruction,
        promptText,
        geminiSchema: DELIVERABLE_SCHEMA,
        thinkingLevel: 'MEDIUM',
        maxOutputTokens: 16_000,
        signal
      })
      const { parsed } = parseSolverJsonWithRepair(res.text)
      refined = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      break
    } catch (error) {
      if (signal.aborted) throw error
      if (isRateLimitError(error) && rateLimitWaits < MAX_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, signal, (sec) => onRateLimitWait?.(sec, rateLimitWaits, MAX_WAITS))
        if (signal.aborted) throw error
        continue
      }
      if (isTransientOverload(error) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        // Busy model / dropped connection: show the same paused countdown as a rate limit
          await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), signal, (sec) =>
            onRateLimitWait?.(sec, overloadAttempts, MAX_TRANSIENT_RETRIES)
          )
        if (signal.aborted) throw error
        continue
      }
      throw error
    }
  }

  const refinedSlides = Array.isArray(refined.slides)
    ? refined.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
    : []
  let refinedSections = Array.isArray(refined.sections)
    ? refined.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
    : []
  const refinedCitations = Array.isArray(refined.citations)
    ? refined.citations.map((c) => String(c || '').trim()).filter(Boolean)
    : []

  // Preserve voice fidelity & human craft on refined prose (even on zero-sample baseline)
  if (refinedSections.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
    refinedSections = await polishPaperSectionsWithVoice({
      apiKey,
      backupApiKey,
      model,
      sections: refinedSections,
      promptContext: `Course: ${effectiveCourse}\nAssignment: ${assignmentTitle || existing.title}\n${refineInstruction}`,
      writingVoice,
      courseContextBlock: effectiveCourseContext || undefined,
      signal
    })
  }

  const candidateBlueprint: DeliverableBlueprint = {
    title:
      (typeof refined.title === 'string' && refined.title.trim()) || existing.title || assignmentTitle,
    subtitle: (typeof refined.subtitle === 'string' && refined.subtitle.trim()) || existing.subtitle,
    kind: existing.kind,
    slides: refinedSlides.length > 0 ? refinedSlides : existing.slides,
    sections: refinedSections.length > 0 ? refinedSections : existing.sections,
    citations: cleanAndDedupeCitations([refinedCitations, existing.citations], effectiveCourseSources),
    humanStepsRemaining:
      Array.isArray(refined.humanStepsRemaining) && refined.humanStepsRemaining.length > 0
        ? refined.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
        : existing.humanStepsRemaining,
    // References an earlier check kept off the References stay listed and counted
    ...(existing.referenceCheck ? { referenceCheck: existing.referenceCheck } : {}),
    // The stated format stays applied to the rebuilt file
    ...(existing.statedFormat ? { statedFormat: existing.statedFormat } : {})
  }

  // Deterministic post-refine regression guard: prevents broken/collapsed revisions from overwriting good files
  const guarded = guardRefinedBlueprint(existing, candidateBlueprint, refineInstruction, critiqueTags)
  if (guarded.rejectedReason) {
    throw new Error(guarded.rejectedReason)
  }

  // References must match a source sent to the writer. The refine request is not a source: it can
  // be the app's own coverage-repair instruction quoting the assignment's reading list.
  const checkedBlueprint = applyReferenceCheck(guarded.blueprint, {
    texts: [refineInstruction, effectiveCourseContext],
    sourceTitles: (effectiveCourseSources || []).map((s) => s.title),
    courseSources: effectiveCourseSources,
    courseName: effectiveCourse,
    courseContextBlock: effectiveCourseContext || undefined,
    // Already matched by the first check (the student's Refine is not given the material again)
    ...(existing.referenceCheck ? { alreadyVerified: existing.citations } : {})
  })

  // Save a point-in-time backup right before overwriting so the student always has 1-click Undo
  const canUndo = saveUndoBackup ? saveDeliverableUndoSnapshot(folderPath) : false

  const refinedSummary = writeDeliverableFiles(checkedBlueprint, effectiveCourse, undefined, {
    exactFolderPath: folderPath
  })
  const refineAngle = synthesizeStudentAngle({
    course: effectiveCourse,
    title: checkedBlueprint.title,
    taskType: checkedBlueprint.kind,
    voiceProfile: writingVoice
  })
  const finalRefined = await maybeAttachPdfDeliverable(checkedBlueprint, refinedSummary, {
    course: effectiveCourse,
    themeId: refineAngle.visualAestheticFamily,
    visualLanguage: refineAngle.visualLanguage
  })
  onReceipt?.({
    changeReceipt: guarded.changeReceipt,
    canUndo,
    guardNote: guarded.guardNote
  })
  return finalRefined
}

