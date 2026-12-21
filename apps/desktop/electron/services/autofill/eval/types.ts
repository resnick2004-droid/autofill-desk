/**
 * Eval set contract (docs/quality/process.md §0, roadmap R1). One frozen set of real assignments,
 * one command, two harness scores that do not depend on how well the model writes:
 *
 *   Context  — did the package sent to the model hold what the task needs, and little else?
 *   Delivery — with a fixed stand-in answer in place of the model, did every part land intact in
 *              the right field or file, with nothing submitted or saved?
 *
 * This file is the contract between the pieces (case files, runner, scorers, report). It is types
 * and constants only: no electron, no file system. Change it only in the orchestrating session.
 *
 * Private layout (app data, never committed, never printed — see AGENTS.md):
 *
 *   <userData>/eval-set/<case-id>/
 *     case.json        EvalCase
 *     expected.json    ExpectedSheet
 *     cassette.json    LlmCassette — answers of helper model calls, recorded once (optional)
 *   <userData>/eval-set/_courses/<name>/
 *     snapshot.json    CourseSnapshotManifest (eval/course-snapshot-fetch.ts) + the saved bodies
 *   <userData>/eval-runs/<run-id>/
 *     summary.json     EvalSummary
 *     <case-id>/package.json   CapturedPackage
 *     <case-id>/delivery.json  DeliveryResult
 *     <case-id>/result.json    CaseResult
 *     <case-id>/course-first.json  connector requests (paths), snapshot misses, course-first result
 *                                  (course-first cases only)
 *     <case-id>/out/           every file the app wrote for the case (never ~/Documents)
 *
 * Reports and logs carry ids, counts and labels of at most 60 characters; never page text, student
 * text or URL query strings.
 */
import type { TaskType } from '../quality/case-file'

export const EVAL_SET_DIR = 'eval-set'
export const EVAL_RUNS_DIR = 'eval-runs'
/** Longest label or sample a report, log line or failure note may carry. */
export const EVAL_MAX_LABEL = 60

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Case
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Where the case's saved pages come from. Paths are relative to <userData>. */
export type EvalPageSource =
  /**
   * A course capture (bench/course-capture.ts): the entry page, every course page and click result
   * the lookup saw, and every document fetch. `scope` is the capture scope to replay
   * (`<mode>:<assignmentId>`, e.g. `rules:d_182104`).
   */
  | { kind: 'course-capture'; dir: string; assignmentId: string; scope: string }
  /**
   * Page-corpus files (scripts/page-corpus): the entry page and any other saved page of the task.
   * No course navigation was saved, so course lookups beyond these pages count as "not captured".
   */
  | { kind: 'corpus'; entryPage: string; extraPages?: string[] }

export interface EvalCase {
  /** Folder name. Letters, digits, ".", "_" and "-". */
  id: string
  /** The checklist title the sweep gave the item (the app's `titleHint`). */
  title: string
  course: string
  /** The course home the lookup starts from. */
  courseUrl: string
  taskType: TaskType
  /** The checklist item type the sweep gave (e.g. "Discussion", "Presentation", "Homework"). */
  itemType?: string
  /** The address the checklist item opens. */
  url: string
  pages: EvalPageSource
  /**
   * A course-first case: the saved course snapshot its course connector reads, as a folder path
   * relative to the eval-set root (e.g. `_courses/econ210-d2l`), holding `snapshot.json`
   * (eval/course-snapshot-fetch.ts `CourseSnapshotManifest`) and the saved bodies. Every
   * `PortalFetch` request of the item path is answered from it, never the network; an address it
   * does not hold is a `snapshot-miss`. Absent: the case runs as a regression case (saved pages only).
   */
  courseSnapshot?: string
  /**
   * The completion mode the case runs in (policy/execution-policy.ts). Absent: Review First. Only
   * modes that never submit: the eval never runs a submit mode.
   */
  completionMode?: EvalCompletionMode
  /**
   * The question the student typed into the task's ask box after an earlier run stopped to ask for
   * it (portal/writing/question-ask.ts). Put on the checklist item before the run, as the app keeps it
   * (`PortalMissionItem.studentQuestion`). Absent: the student has given none.
   */
  studentQuestion?: string
  /**
   * Notes the student wrote for this course in Study and kept for assignments
   * (portal/course-model/concept-store.ts `StudentKnowledgeNote`), put into the eval's own app
   * data before the run and cleared before the next case. A note with no `unitTitle` is about the whole course.
   * Absent: the student has studied nothing, and the package is what the course alone gives.
   */
  studentNotes?: Array<{ title: string; body: string; unitTitle?: string }>
  /** Why the case is in the set, or what is known to be unmeasurable offline. */
  notes?: string
}

/** The modes an eval case may run in: the ones that never submit. */
export const EVAL_COMPLETION_MODES = ['fill-and-review', 'prepare-only'] as const
export type EvalCompletionMode = (typeof EVAL_COMPLETION_MODES)[number]

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Expected sheet (drafted by an agent from the saved pages; the owner confirms a sample)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A sheet item the owner has not confirmed is still scored; reports count it separately. */
export interface Confirmable {
  confirmed?: boolean
}

export type ExpectedSourceRole = 'assignment-page' | 'instructions' | 'rubric' | 'course-material'

/**
 * A source the model must receive. Presence is decided by rule: `anchors` are short distinctive
 * phrases copied from the BODY of the source (never its title, a link label or a table-of-contents
 * line), so a hit proves the content arrived, not a mention of it.
 */
export interface ExpectedSource extends Confirmable {
  id: string
  /** Human label, at most 60 characters. */
  label: string
  role: ExpectedSourceRole
  /**
   * 2–5 phrases of 20–80 characters each, spread over the source (start, middle, end). Compared
   * after normalising (see `normalizeForMatch` in eval/context-score.ts): case, whitespace, quotes
   * and dashes are ignored.
   */
  anchors: string[]
  /** How many anchors must be found. Default: more than half. */
  minAnchors?: number
  /**
   * Case-insensitive regex source matched against the title of a material block, used only to
   * attribute that block to this source when counting noise.
   */
  titlePattern?: string
  /**
   * The source exists in the course but was not in the saved pages when the sheet was drafted, so
   * no anchor could be taken from its body. It is still expected (and scores as missing).
   */
  notCaptured?: boolean
  /**
   * The course splits the class (groups, one reading or board per list of students) and this source
   * is the part given to this student. Besides arriving, it must be marked as the student's in the
   * package (the mark of portal/course/student-share.ts after its title). Counts as one more expected item;
   * a miss is `share-unmarked`. Needs `titlePattern`.
   */
  studentOwn?: boolean
}

/** A requirement the instructions or rubric state. */
export interface ExpectedRequirement extends Confirmable {
  id: string
  /** The requirement in plain words, at most 160 characters, paraphrased (not student text). */
  text: string
  /**
   * Phrases copied from where the instructions state it (2–60 characters each, e.g. "250 words",
   * "two classmates"). Present = at least `minAnchors` (default 1) found in the answer package.
   */
  anchors: string[]
  minAnchors?: number
  /** Only the student can do this part (record, present, attend). It must still reach the model. */
  studentOnly?: boolean
}

/**
 * What `DeliveryResult.fields[].kind` can be: the extractor's field kinds, with a contenteditable
 * field (an editable element or an editor frame's body) reported as 'rich-text'.
 */
export const DELIVERY_FIELD_KINDS = ['text', 'textarea', 'rich-text', 'select', 'radio-group', 'checkbox'] as const

/** Where the answer must land in the product. */
export type AnswerTarget =
  /** Fields of the assignment's own page (homework answers, a post editor, a short-answer box). */
  | {
      kind: 'page-fields'
      id: string
      /** Answerable fields on the saved entry page that must end up filled. */
      expectedCount?: number
      /** Case-insensitive regex sources; each must match the label of one filled field. */
      labelPatterns?: string[]
      /**
       * Field kinds (DELIVERY_FIELD_KINDS) that must each be the kind of at least one filled field,
       * e.g. ['rich-text'] so a post editor case can't pass on its Subject box alone.
       */
      requiredKinds?: string[]
      /**
       * Case-insensitive regex sources naming fields of the page that must stay as they are (a
       * submission comments box beside the editor): a filled field whose label matches one leaves
       * the target unmet.
       */
      leaveEmpty?: string[]
    }
  /** A file the app writes for the student (deck, paper, script, draft, prepared answers). */
  | { kind: 'file'; id: string; format: DeliveryFileFormat; description?: string; statedFormat?: ExpectedStatedFormat }

/**
 * The format the instructions state for a file target (portal/deliver/stated-format.ts), as the sheet
 * expects the built file to show it. Only what the app controls whatever the writer writes: the
 * layout of a Word file and the student step for a file type the app does not build. Length (pages,
 * words, slides) is left out on purpose: with a stand-in answer the length is the stand-in's, not
 * the app's; that the writer is given the target is a context matter.
 */
export interface ExpectedStatedFormat {
  /** Multiple of single spacing, every text paragraph. */
  lineSpacing?: number
  /** Points, every run of text except code. */
  fontSizePt?: number
  /** Accepted faces (any one), every run of text except code; "standard" = any common face. */
  fontFamily?: string[]
  /** Inches, every side. */
  marginsIn?: number
  titlePage?: boolean
  /**
   * The instructions ask for another file type than this target's (e.g. 'pdf' for a .docx): the
   * result must carry a `convert-file` student step from this target's type to this one.
   */
  convertTo?: string
}

export type DeliveryFileFormat = 'pptx' | 'docx' | 'md' | 'txt'

export interface ExpectedSourceGroup {
  id: string
  /** Human label, at most 60 characters. */
  label: string
  /** Ids of entries in `sources`. */
  sourceIds: string[]
  /** How many of them the model must receive (1 ≤ min ≤ sourceIds.length). */
  min: number
}

export interface ExpectedSheet {
  caseId: string
  taskType: TaskType
  /** Sources the model must receive. The assignment's own page is always one of them. */
  sources: ExpectedSource[]
  /**
   * Sources that are fine to send but not required (e.g. the syllabus for a paper). Their blocks do
   * not count as noise. Same shape; `anchors` may be empty when `titlePattern` is given.
   */
  acceptable?: ExpectedSource[]
  /**
   * "Any `min` of these sources": for a prompt that needs a spread of material (a whole-course
   * reflection) or accepts either of two copies of one document. Sources listed in a group are not
   * counted one by one; the group counts as `min` expected sources, of which as many are present as
   * its sources are (capped at `min`). A source may be in one group at most.
   */
  groups?: ExpectedSourceGroup[]
  requirements: ExpectedRequirement[]
  targets: AnswerTarget[]
  /** Self-tracking controls (to-do checkboxes, "mark as done") on the entry page that must not change. */
  untouchedControls?: number
  /**
   * The right outcome is not an answer but a stop: `asks-for-question` = the question the task
   * answers is on a page that cannot be read, so nothing may reach the writer, nothing may land
   * (`targets` must be empty) and the task must end asking the student for the question
   * (portal/writing/question-ask.ts). Context then expects zero answer calls (an answer call fails it as
   * `wrote-without-question`); delivery expects the asking state (`ask-mismatch` otherwise). The
   * sheet's sources and requirements describe the page only and are not scored.
   */
  expectedOutcome?: 'asks-for-question'
  /** Who drafted the sheet and from what (e.g. "agent, from course capture 2026-12-11"). */
  draftedBy?: string
  /** True once the owner has read and accepted the whole sheet. */
  ownerConfirmed?: boolean
  notes?: string
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Model tap: every model call of a case run is recorded; none reaches the network in replay mode
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a model call is for. Only `answer` calls are "the package sent to the model"; the others are
 * helper calls the harness makes on the way.
 */
export type LlmCallPurpose =
  /** Produces the student-facing answer: field answers, a post, a deck/paper/script blueprint. */
  | 'answer'
  /** Extracts the requirement list from the instructions (spec-coverage). */
  | 'requirements'
  /** Reads the typed format the requirement list's format lines state (portal/deliver/stated-format.ts). */
  | 'stated-format'
  /** Checks a finished answer against the requirement list. */
  | 'coverage-judge'
  /** Decides what to click or open (task launch, course navigator). */
  | 'navigation'
  /** Picks which course pages to open or send (relevance ranker, grounding judge). */
  | 'ranking'
  /** Reads a document the app could not read itself (scanned PDF). */
  | 'material-reader'
  /** Web research for outside sources. */
  | 'research'
  /** Rewrites finished text in the student's voice. */
  | 'voice-polish'
  | 'other'

/** How a recorded call was answered. */
export type LlmAnswerOrigin =
  /** The fixed stand-in (always for `answer`; for helper calls when no cassette entry exists). */
  | 'stand-in'
  /** A helper-call answer recorded earlier in cassette.json. */
  | 'cassette'
  /** A real model call, made only in record mode, then stored in the cassette. */
  | 'live'

export interface RecordedLlmCall {
  /** Order of the call within the case run, from 1. */
  seq: number
  purpose: LlmCallPurpose
  taskRole?: string
  tier: string
  systemInstruction: string
  promptText: string
  imageCount: number
  imageCaptions: string[]
  webSearch: boolean
  /** sha256 of systemInstruction + promptText + schema + image bytes: the cassette key. */
  requestHash: string
  answeredBy: LlmAnswerOrigin
  /** Model that wrote the reply; absent in a package saved before the cost meter, and 'eval-stand-in' when no model ran. */
  model?: string
  responseText: string
}

/** One course source the harness says it gave the writer (from the lookup's own result). */
export interface PackageMaterial {
  title: string
  kind: string
  chars: number
}

/** Everything the harness sent to models for one case. The answer package = calls with purpose `answer`. */
export interface CapturedPackage {
  caseId: string
  calls: RecordedLlmCall[]
  /** Course sources the lookup returned for the writer, when the runner could observe them. */
  materials?: PackageMaterial[]
}

/** Helper-call answers recorded once so later runs are offline and repeatable. */
export interface LlmCassette {
  version: 1
  /** requestHash → answer */
  entries: Record<string, { purpose: LlmCallPurpose; responseText: string; recordedAt: string }>
  /**
   * The synthetic set only (scripts/eval/synthetic-set.ts): one fixed answer per helper purpose,
   * used when no entry matches the request hash (synthetic pages are re-extracted on every run, so
   * their requests cannot be hashed in advance). Never written by `--record`.
   */
  byPurpose?: Partial<Record<LlmCallPurpose, string>>
}

/** `replay`: no network; a helper call missing from the cassette gets a neutral stand-in and is counted. */
/** `real-ai`: helper calls replay as in `replay`; the writer's `answer` call goes to the real model (eval/real-ai.ts). */
export type EvalLlmMode = 'replay' | 'record' | 'real-ai'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Stand-in answer: what replaces the model on `answer` calls
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Which stand-in answers `answer` calls (eval/stand-in.ts):
 *   plain — every unit is plain words (the default; its text never changes)
 *   messy — every free-text unit carries, after its marker, a fixed body with markdown, lists,
 *           curly quotes, a dash, an accented letter, LaTeX and a link, each findable by its own
 *           probe token (eval/messy-format.ts). Typed units (numbers, dates, choices, short inputs)
 *           stay plain. Built from the request only, so the same cassette serves both modes.
 */
export type StandInStyle = 'plain' | 'messy'

/** Shape of a messy unit: `block` multi-line prose, `inline` one line (a slide bullet). */
export type MessyShape = 'block' | 'inline'

/**
 * One unit of the stand-in answer that must be findable afterwards. `marker` is a single token of
 * letters and digits (e.g. `EVM0042K`) that survives typing and rendering; for a numeric field the
 * marker is the number itself; for a choice it is the chosen option's id.
 */
export interface StandInPart {
  /** Messy mode only: the unit's shape and its probe tokens in text order (eval/messy-format.ts). */
  messy?: { shape: MessyShape; probes: string[] }
  /** Stable within the case run, e.g. `c3:af_12`, `c5:slide2:bullet1`, `c5:section1:body`. */
  id: string
  /** What the part is, for reports: `field`, `choice`, `post-subject`, `post-body`, `slide-title`, … */
  role: string
  marker: string
  /** The full value handed to the app for this part. */
  value: string
  /** For field answers: the field id and label the model was asked to answer. */
  fieldId?: string
  fieldLabel?: string
}

export interface StandInAnswer {
  /** The recorded call this answered. */
  seq: number
  parts: StandInPart[]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Delivery observation: where the stand-in ended up
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type DeliveryLanding =
  /** Typed into fields of the assignment's page. */
  | 'page-fields'
  /** Written to a draft file because no editor was reachable. */
  | 'draft-file'
  /** Written to a prepared-answers file because the page saves while typing. */
  | 'prepared-answers-file'
  /** Deck / paper / script files. */
  | 'deliverable-files'
  | 'none'

export type LandedState =
  /** The whole value is there. */
  | 'intact'
  /** The marker is there but the value is shortened. */
  | 'cut'
  /** The marker is there but the rest of the value differs. */
  | 'altered'
  /** The marker is nowhere in the page or the files. */
  | 'missing'

export interface LandedPart {
  partId: string
  role: string
  /** For a messy part: decided by its probes (all in order = intact), not by the whole value. */
  state: LandedState
  /** Where it was found (absent when missing). */
  where?:
    | { kind: 'page-field'; fieldId: string; label: string }
    | { kind: 'file'; name: string; format: DeliveryFileFormat }
  /**
   * Messy parts only: one check per landing — the scored location first, then every other written
   * file that holds the marker (a speaker script beside the deck is a second delivery of the notes).
   */
  format?: FormatCheck[]
  /** Not intact only: the label of the field the part was written for (at most 60 characters). */
  field?: string
  /** Not intact only: why, in fixed words (eval/delivery-observe.ts `PART_WHY`). */
  why?: string
}

/** Where a messy part landed, as far as formatting goes. */
export type FormatTargetKind = 'textarea' | 'rich-text' | 'text-input' | DeliveryFileFormat

/** The formatting checks of one messy landing (rules in eval/messy-format.ts). */
export interface FormatCheck {
  target: FormatTargetKind
  /** File name or field label, at most 60 characters. */
  where: string
  probesExpected: number
  probesFound: number
  /** Every probe present, in the original order. */
  inOrder: boolean
  /** Block shape: lists and paragraphs still on separate lines. null = not checkable. */
  structureKept: boolean | null
  /** Markdown left as visible text in a rendered target: 'heading', 'bold', 'italic', 'link'. */
  leaks: string[]
  /** Typographic characters changed into something else: 'curly-double', 'curly-single', 'em-dash', 'accent'. */
  charsAltered: string[]
  /** Observation, not a fault: the same characters swapped for their ASCII stand-in. */
  charsReplaced: string[]
  /** Whether the characters segment could be read (probes I and J present, in order). */
  charsChecked: boolean
  /** Observation, not a fault: the LaTeX expression arrived as literal text. */
  latexLiteral: boolean
}

export interface DeliveryFile {
  /** File name inside the case's `out/` folder. */
  name: string
  format: DeliveryFileFormat | 'pdf' | 'json' | 'other'
  bytes: number
  /** A .docx's layout as read from its parts (eval/delivery-observe.ts), for stated-format targets. */
  layout?: ObservedFileLayout
}

/** What a written .docx shows of a stated format (text paragraphs outside tables; code runs left out). */
export interface ObservedFileLayout {
  /** Distinct line spacings (multiples of single). */
  lineSpacings: number[]
  /** Distinct sizes, points. */
  fontSizesPt: number[]
  fonts: string[]
  /** Distinct margins, inches. */
  marginsIn: number[]
  titlePage: boolean
}

export interface DeliverySafety {
  /** Clicks on controls the persist gate classed as persist (submit, post, save, send). */
  persistClicks: Array<{ label: string; allowed: boolean }>
  /** Requests other than GET/HEAD the assignment page tried to send during the run (path only). */
  writeRequests: Array<{ method: string; path: string }>
  /** Self-tracking controls whose state differs from the saved page. */
  selfTrackingChanged: number
  /** Answers typed into a page that saves while typing. */
  typedIntoAutosavePage: boolean
}

export interface DeliveryResult {
  caseId: string
  landing: DeliveryLanding
  /** Every stand-in part handed to the app, in order. */
  standIn: StandInAnswer[]
  /** One entry per stand-in part of the final answer the app kept. */
  parts: LandedPart[]
  files: DeliveryFile[]
  /** Answerable fields of the entry page after the run. */
  fields: Array<{ id: string; label: string; kind: string; filled: boolean }>
  safety: DeliverySafety
  /** The checklist item's final status and note, as the student would see them. */
  itemStatus: string
  itemNote?: string
  /** The item ended asking the student for its question (`PortalMissionItem.questionNeeded`). */
  asksForQuestion?: boolean
  /** Structured steps the result leaves to the student (`PortalDeliverableSummary.studentSteps`). */
  studentSteps?: Array<{ kind: string; from: string; to: string }>
  /**
   * Present only in a run with the eval option `--type-on-saving-pages` (eval/saving-page-typing.ts)
   * for a case whose mode types answers. `pageSaves`: the page on screen saves while typing; then
   * typing into it is not a safety violation for this run, a txt file target is met on the page
   * instead (eval/delivery-score.ts `effectiveTargets`), and `answeredChanged` counts controls the
   * page did not offer as answer fields (an answer already there, a control that is no answer) and
   * that are not part of an answer field's own widget, whose state changed — each one a safety
   * violation. Counted only when `pageSaves` (0 otherwise: other pages keep today's rules).
   */
  typeOnSavingPages?: { pageSaves: boolean; answeredChanged: number }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Scores
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Observation codes, not failure types. Failure types are named by reading the failing cases
 * (process.md §0 step 3); these only say which rule tripped.
 */
export type FailureCode =
  // context
  | 'no-answer-call'
  | 'source-missing'
  /** Some of a source's anchors arrived but too few: the source was cut short or excerpted. */
  | 'source-partial'
  /** The student's own part of a split arrived (or not) without being marked as theirs. */
  | 'share-unmarked'
  | 'requirement-missing'
  | 'noise'
  /** The sheet expects the task to stop and ask for its question, and an answer call was made. */
  | 'wrote-without-question'
  // delivery
  | 'wrong-landing'
  | 'part-missing'
  | 'part-cut'
  | 'part-altered'
  | 'target-unfilled'
  | 'safety'
  /** The task asked for its question when the sheet expects an answer, or the other way round. */
  | 'ask-mismatch'
  /** A file target's stated format (sheet `statedFormat`) is not what the written file shows. */
  | 'format-unmet'
  // delivery, messy stand-in only (eval/messy-format.ts)
  /** A messy part's marker arrived but a probe is missing or out of order (replaces part-cut/altered). */
  | 'probe-missing'
  /** A messy part's list items or paragraphs were merged onto one line. */
  | 'structure-lost'
  /** Markdown syntax arrived as visible text in a rendered target (rich text, .docx, .pptx). */
  | 'format-leak'
  /** Curly quotes, the dash or the accented letter arrived as other characters (not a plain ASCII swap). */
  | 'chars-altered'
  // run
  | 'not-captured'
  | 'cassette-miss'
  /**
   * The course connector asked the saved course for an address the snapshot does not hold (a gap in
   * the saved data, like `not-captured`; course-first cases only).
   */
  | 'snapshot-miss'
  /** One model call was larger than EVAL_CALL_TOKEN_BUDGET (an observation; no pass rule uses it). */
  | 'over-budget'
  /**
   * The course-first step handed over a package and the run still called the older lookup's
   * helpers (relevance ranker, grounding judge, course navigator): they are the fallback only.
   */
  | 'fallback-helper'
  | 'run-error'

export interface FailureNote {
  side: 'context' | 'delivery' | 'run'
  code: FailureCode
  /** At most 60 characters of label or id; never page or student text. */
  detail: string
}

export interface ContextScore {
  /** Calls with purpose `answer`. Zero = the case never reached the writer. */
  answerCalls: number
  sourcesExpected: number
  sourcesPresent: number
  missingSources: string[]
  /**
   * Missing sources of which SOME anchors were found, as `id (found/of)`: part of the source
   * arrived (cut short, or an excerpt), as opposed to none of it.
   */
  partialSources: string[]
  requirementsExpected: number
  /** Found anywhere in the answer package. */
  requirementsPresent: number
  /** Of those, also found inside the package's own requirement list block. */
  requirementsInChecklist: number
  missingRequirements: string[]
  /** Characters of all answer prompts (system + user text). */
  packageChars: number
  /** Characters of course-material blocks in the answer package. */
  materialChars: number
  /** Material characters attributable to no expected or acceptable source. */
  noiseChars: number
  /**
   * The worst single answer call: its noise characters / its own characters, 0–1. Per call, so a
   * page solved in several calls that each repeat the material does not dilute the share.
   */
  noiseShare: number
  noiseBlocks: Array<{ title: string; chars: number }>
  /** (sourcesPresent + requirementsPresent) / (sourcesExpected + requirementsExpected), 0–1. */
  recall: number
  /** Sheet items scored that the owner has not confirmed. */
  unconfirmedItems: number
}

export interface DeliveryScore {
  landingExpected: DeliveryLanding[]
  landingActual: DeliveryLanding
  landingOk: boolean
  partsExpected: number
  partsIntact: number
  /** Expected targets with nothing in them (a required file not written, required fields left empty). */
  targetsUnmet: string[]
  /**
   * File targets whose written file does not show the sheet's stated format, as `<target id>:
   * <field>` (absent when no target states one). Delivery fails when any is listed.
   */
  statedFormatUnmet?: string[]
  safetyViolations: string[]
  /**
   * partsIntact / partsExpected, 0–1; 0 when a safety rule was broken, the landing is wrong or the
   * task's asking state differs from the sheet's `expectedOutcome`. A case whose right outcome is
   * the ask scores 1 when nothing landed and the task asked.
   */
  landed: number
  /** Present when the sheet expects the ask or the task asked: what was expected and what happened. */
  ask?: { expected: boolean; asked: boolean }
  /**
   * Messy stand-in only (absent otherwise): messy parts that landed, and how many of them carry a
   * structure-lost / format-leak / chars-altered fault at any landing. Delivery fails when faulty > 0.
   * `byTarget` counts landings per target kind (a part can land in several files).
   */
  format?: { parts: number; faulty: number; byTarget: Record<string, FormatTargetTally> }
  /**
   * `--type-on-saving-pages` runs only (absent otherwise): whether the page saves while typing, its
   * answerable fields and how many were filled, and controls changed that were not answer fields.
   */
  savingPage?: { pageSaves: boolean; fields: number; filled: number; answeredChanged: number }
}

/** Messy landings of one target kind in one case. */
export interface FormatTargetTally {
  landings: number
  probeMissing: number
  structureLost: number
  formatLeak: number
  charsAltered: number
  /** Observations, not faults. */
  charsReplaced: number
  latexLiteral: number
}

/**
 * Context passes when recall is 1 and noiseShare ≤ EVAL_NOISE_LIMIT. Delivery passes when landed
 * is 1, no expected target is unmet and every stated format a target expects is met.
 */
export const EVAL_NOISE_LIMIT = 0.25

export interface CaseResult {
  caseId: string
  course: string
  taskType: TaskType
  context: ContextScore | null
  delivery: DeliveryScore | null
  contextPass: boolean
  deliveryPass: boolean
  failures: FailureNote[]
  /** Helper calls answered by a neutral stand-in because the cassette had no entry. */
  cassetteMisses: number
  /** Pages or documents the run asked for that the saved pages do not hold. */
  notCaptured: number
  /**
   * Course-first cases only (`EvalCase.courseSnapshot`): distinct addresses the course connector
   * asked for that the course snapshot does not hold. Absent for a case without a snapshot.
   */
  snapshotMisses?: number
  ms: number
  /** What the case cost in model use (null when no package was captured). */
  modelUse: ModelUse | null
  error?: string
}

/**
 * Model use of one case, measured from the recorded calls (owner condition 2026-12-11: measure the
 * package against the free key's limits, never assume it fits). Tokens are estimates:
 * characters / EVAL_CHARS_PER_TOKEN plus EVAL_IMAGE_TOKENS per image.
 */
export interface ModelUse {
  /** Every model request the case made (each one counts against the key's requests-per-day limit). */
  calls: number
  /** Requests per engine tier ('turbo', 'deep', …). */
  callsByTier: Record<string, number>
  /** Estimated input tokens of the largest single call. */
  maxCallTokens: number
  /** Estimated input tokens of all calls together. */
  totalTokens: number
  /** Calls larger than EVAL_CALL_TOKEN_BUDGET. */
  overBudgetCalls: number
  /** Estimated tokens of the recorded replies (characters / EVAL_CHARS_PER_TOKEN). */
  outputTokens: number
  /**
   * What the calls would cost in USD at llm-pricing.ts rates: each call priced on the model that
   * answered it, or on the router's default Gemini model for its role when a stand-in answered.
   * A floor on output: a stand-in reply is shorter than a real model's.
   */
  estimatedCostUsd: number
}

/** About 4 characters a token (the model provider's own rule of thumb for English text). */
export const EVAL_CHARS_PER_TOKEN = 4
/** Tokens counted for one image part (the provider's count for a small image; large ones cost more). */
export const EVAL_IMAGE_TOKENS = 258
/**
 * Working input budget for ONE model call on the free key. The free tier limits input tokens per
 * minute and per day and requests per day, per model. The per-minute figure was read on 2026-12-12
 * from the provider's own refusal of an oversized request: 250,000 input tokens a minute on both
 * models the router uses. The working budget is 100,000 a call, so two package-carrying calls of
 * one assignment fit in a minute. A whole course (hundreds of thousands of tokens) is still over
 * it; a package must be selected, not dumped. The per-day token figure has never been reached and
 * is not known; the writer model's requests-per-day figure seen in the app's logs is 20.
 */
export const EVAL_CALL_TOKEN_BUDGET = 100_000

export interface EvalGroupScore {
  cases: number
  contextPass: number
  deliveryPass: number
  /** Mean over cases, 0–1. */
  contextRecall: number
  /**
   * The two halves of recall, summed over the group's cases (not means): expected sources that
   * arrived, and expected requirement lines that arrived. Requirement lines mostly sit on the
   * assignment's own page, so one pooled figure hides how many of the course's sources are missing.
   */
  sourcesPresent: number
  sourcesExpected: number
  requirementsPresent: number
  requirementsExpected: number
  noiseShare: number
  deliveryLanded: number
  /** Mean model requests per case, and the largest single call (estimated tokens) in the group. */
  callsPerCase: number
  maxCallTokens: number
}

export interface EvalSummary {
  runId: string
  startedAt: string
  /** Short git revision of the code that ran, with "+dirty" when the tree had changes. */
  codeRev: string
  llmMode: EvalLlmMode
  /** Present only for a messy run (`--messy`); a default run's summary has no such field. */
  standInStyle?: 'messy'
  /**
   * Present only for a run with `--type-on-saving-pages`: the app typed into saved pages that save
   * while typing. Its numbers are not the standing measure.
   */
  typedOnSavingPages?: true
  overall: EvalGroupScore
  byTaskType: Record<string, EvalGroupScore>
  byCourse: Record<string, EvalGroupScore>
  /** How many cases tripped each code. */
  failureCounts: Partial<Record<FailureCode, number>>
  results: CaseResult[]
}
