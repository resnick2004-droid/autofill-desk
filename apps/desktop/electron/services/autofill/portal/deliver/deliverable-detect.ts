import { type CourseHandIn, type PortalDeliverableKind } from '@copilot/shared'
import { type DomPageSnapshot } from '../../browser/types'
import { detectOpenWritingTask } from '../writing/open-writing'
import { fileKindOfTypes, handInRoute, type HandInRoute } from '../course/hand-in'
import { DeliverableDetectionResult, WorkLaneClassification } from './deliverable-types'

export const COMMENT_FIELD_RE =
  /\b(comment|comments|note to instructor|optional note|message to instructor|submission comment|additional notes?|add a comment)\b/i
export const PROCTORED_OR_STUDENT_ONLY_RE =
  /\b(proctor(?:ed|ing|io)?|lockdown\s*browser|respondus|honorlock|examplify|examsoft|proctoru|webcam\s*monitor(?:ing|ed)?|launch\s+lockdown|requires\s+proctoring|in-?person\s+(?:final\s+)?(?:exam|midterm|test|assessment)|oral\s+exam|physical\s+lab|wet\s+lab|sso\s+sign-?in|sign-?in\s+wall|login\s+wall)\b/i
export const SLIDE_DECK_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|\bslides\b|keynote|pitch\s*deck|google\s*slides)\b/i
export const PRESENTATION_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|slides?|presentation|keynote|pitch\s*deck|google\s*slides)\b/i
export const PAPER_RE =
  /\b(essay|research\s*paper|term\s*paper|lab\s*report|report|literature\s*review|case\s*study|memo|\.docx\b|docx|\.pdf\b|word\s*document|written\s*paper|(?:reflection|short|final|response|reaction|position|critical|analytical|argumentative|policy|seminar|midterm)\s*paper)\b/i
export const PAPER_UPLOAD_META_RE =
  /\b(file\s+upload|dropbox|essay|research\s*paper|term\s*paper|lab\s*report|case\s*study|literature\s*review|written\s*paper|reflection\s*paper|\.docx\b|\.pdf\b)\b/i
// The Flip video tool is named only by its old name (Flipgrid) or its address: "flip" alone is an
// everyday verb ("hard to flip" in a classmate's post), and the tool itself closed in September 2024.
export const RECORDING_RE =
  /\b(video\s*(?:recording|assignment|submission|pitch|reflection|response)|record\s+(?:a\s+)?(?:video|presentation|yourself|audio)|webcam\s*record(?:er|ing)?|record\s+from\s+webcam|panopto|bongo|flip\.com|flipgrid|voicethread|narrated|spoken\s*(?:presentation|pitch)|audio\s*reflection|5-minute\s*spoken|\.mp4\b|\.mov\b|\.webm\b|\.m4a\b|\.mp3\b)\b/i
/** A title that says outright the work is done in writing, whatever else it names. */
export const WRITTEN_WORK_TITLE_RE = /\b(?:written|in\s+writing|text\s+(?:repl(?:y|ies)|posts?|responses?|reflections?))\b/i
export const FILE_UPLOAD_TEXT_RE =
  /\b(add\s+a\s+file|upload\s+(?:your\s+)?(?:file|submission|slides?|paper|deck|document|video|audio|recording)|drop\s+files?\s+here|accepted\s+file\s+types|\.pptx|\.docx|\.pdf|\.mp4|\.mov)\b/i
export const INTERACTIVE_TEXT_TYPE_RE =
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

export const FILLABLE_LANE: WorkLaneClassification = {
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
export function laneFromHandIn(route: HandInRoute, item: Parameters<typeof classifyWorkLaneFromMetadata>[0]): WorkLaneClassification {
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

export function laneFromWords(item: { title: string; itemType?: string; summary?: string; importanceReason?: string }): WorkLaneClassification {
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
  // What the page asks for is read from its own text, never its chrome: a course menu names every
  // tool of the course on every page ("Video Assignment"), so a quiz or a list page would read as
  // a recording task (saved Brightspace course pages, 2026-12-21). The proctored-exam gate below
  // still reads the menu too: a wrong study guide costs less than touching a locked exam.
  const askedText =
    snapshot.contentText === undefined
      ? combinedText
      : `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''} ${snapshot.title} ${snapshot.contentText.slice(0, 8000)} ${(meta?.instructionsHint || '').slice(0, 8000)}`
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
    FILE_UPLOAD_TEXT_RE.test(askedText) ||
    Boolean((snapshot as DomPageSnapshot & { hasFileUpload?: boolean }).hasFileUpload)

  const wantsSlides = PRESENTATION_RE.test(askedText)
  const wantsExplicitDeck = SLIDE_DECK_RE.test(askedText)
  const wantsPaper = PAPER_RE.test(askedText)
  const requiresRecording = RECORDING_RE.test(askedText)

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
      ? `Detected video/audio recording assignment (named by “${(askedText.match(RECORDING_RE)?.[0] || '').slice(0, 40)}”) — blocked Comments misfill; writing Teleprompter script & cue sheet.`
      : isFileUploadDeliverable
        ? `Detected file-upload ${kind} deliverable — blocked Dropbox Comments misfill.`
        : isDeliverablePage
          ? `The title names a ${kind} and the course holds its instructions — preparing the file.`
        : 'Standard interactive form page.'
  }
}
