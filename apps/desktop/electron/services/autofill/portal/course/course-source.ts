/**
 * Course material as data — the R2 contract (docs/archive/roadmap-2026-12-13.md R2, docs/decisions.md "Course-first plan").
 *
 * One universal interface (`CourseSource`): list a course as a tree, read one item of it. Behind it,
 * a small read-only connector per major portal (the portal's own data interface, reached through the
 * student's signed-in tab). A portal with no connector is served by today's click-navigation lookup
 * (portal/fallback/reactive-grounding.ts), which stays as the fallback and takes no per-site patches.
 *
 * For one assignment the package is then selected by rule, not searched for:
 *   1. place the assignment in the tree (its own node, its module/week, its siblings);
 *   2. take its instructions from where they really are (its node, its module's description, its
 *      upload folder, the same series' earlier instance, the syllabus);
 *   3. take the material of its own unit and every document the instructions name;
 *   4. send each chosen source whole, in priority order, inside a measured budget.
 * No model request is spent on any of this (requests per day is the free key's tight limit).
 *
 * This file is types and constants only. Nothing here knows a portal. Change it only through the
 * orchestrator: builders build against it.
 *
 * Rules every implementation keeps:
 *  - Read-only. A connector issues GET requests only, through `PortalFetch`, and never an address
 *    that submits, posts, marks done or starts an attempt.
 *  - Never cut text. A node description and an item's text are returned whole; the only place text
 *    is ever dropped is the package step, by the budget below, and it says so in its log.
 *  - Validate outcomes. Text that is viewer buttons, glyph noise or empty is reported by `quality`,
 *    never passed on as material.
 *  - Nothing private in logs: titles may be logged, addresses only through `redactUrlForTrace()`,
 *    never a query string, never body text beyond 60 characters.
 */

import type { CourseHandIn } from '@copilot/shared'

export type { CourseHandIn }

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The course tree
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type CourseNodeKind =
  /** A container: a week, unit, module or folder. */
  | 'module'
  /** A document the portal stores: PDF, DOCX, PPTX, an HTML page, a media file. */
  | 'file'
  /** An outside address (a reading on the web, a post board, a shared document, a video). */
  | 'link'
  /** Something the student hands work in to (an upload folder, an assignment). */
  | 'assignment'
  | 'discussion'
  | 'quiz'
  /** An outside tool launched from the course (a homework platform). */
  | 'tool'
  /** A self-tracking list ("mark as done"). Never material, never filled (AGENTS.md). */
  | 'checklist'
  | 'other'

export interface CourseLink {
  text: string
  /** Absolute address. */
  href: string
}

export interface CourseNode {
  /** Unique in the tree and the same on every read of the course: `<kind>:<portal id>`. */
  id: string
  parentId: string | null
  kind: CourseNodeKind
  title: string
  /** Position among its siblings, from 0, in the order the portal shows them. */
  order: number
  /**
   * Plain text that comes with the tree itself: a module's description, an upload folder's
   * instructions, a discussion topic's prompt. Whole. Empty or absent when there is none.
   */
  description?: string
  /** Addresses found in the description's markup (post boards, shared documents, readings). */
  descriptionLinks?: CourseLink[]
  /**
   * The address the student would open for this node (absolute), when there is one. A connector
   * keeps only the query parameters that identify the item, so that "same item" can be decided
   * generically: same origin and path, and every parameter of the node's address present with the
   * same value in the other address.
   */
  url?: string
  /** Other addresses that open the same item (a link form, a viewer form). Same rule as `url`. */
  altUrls?: string[]
  /** For a file: its name with extension, when the tree gives it. */
  fileName?: string
  /**
   * True when `readItem` has something to fetch beyond the description (a file's bytes, a page).
   * False for containers and for nodes whose whole content is the description.
   */
  readable: boolean
  /** ISO 8601, when the portal gives a due date. */
  dueAt?: string
  /** Hidden from students or not yet released: kept in the tree, never selected. */
  hidden?: boolean
  /**
   * An activity's ways of handing work in, as the portal's own record of it states them (an
   * assignment's submission types, an upload folder's submission type). Absent when the record says
   * nothing; a discussion or a quiz node without it is a post or a quiz by its kind (`dueItemOf`).
   */
  handIn?: CourseHandIn[]
  /** For a file hand-in: the file types the portal takes (lower case, no dot), when it lists them. */
  handInFileTypes?: string[]
}

export interface CourseTree {
  version: 1
  /** `CourseSource.id` of the connector that read it. */
  sourceId: string
  courseName: string
  courseUrl: string
  /** Epoch ms of the read. */
  readAt: number
  /** Parents before their children, siblings in `order`. */
  nodes: CourseNode[]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading documents whole
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a reader could get out of a document.
 *  - `text`: readable language, whole.
 *  - `scanned`: pages are images and local text recognition got no readable text out of them (or
 *    did not run); `text` is whatever text layer the file has, often ''.
 *  - `unreadable`: bytes are a document but no readable text came out (undecodable fonts, damaged).
 *  - `media`: audio, video or an image; no text.
 *  - `empty`: nothing there.
 */
export type DocumentTextQuality = 'text' | 'scanned' | 'unreadable' | 'media' | 'empty'

/** A page of a paged document starts with this line: `[[page 12]]`. */
export const PAGE_MARK_RE = /^\[\[page (\d+)\]\]$/m
export function pageMark(n: number): string {
  return `[[page ${n}]]`
}

export interface DocumentText {
  /** Whole text. Paged documents carry a `pageMark(n)` line before each page's text. */
  text: string
  quality: DocumentTextQuality
  kind: 'pdf' | 'docx' | 'pptx' | 'html' | 'text' | 'unknown'
  /** Pages (PDF) or slides (PPTX), when known. */
  pages?: number
  /** Pages that had no text layer (candidates for text recognition). */
  imagePages?: number
  /**
   * Image pages that went through local text recognition, when it ran and its text was kept
   * (`quality: 'text'`). Fewer than `imagePages` when a page or time limit stopped it early.
   */
  recognizedPages?: number
  /**
   * Why text recognition stopped before every image page was read; absent when it read them all.
   * `pages`: the page limit (OCR_LIMITS.maxPages), the same on every computer, so the text is what
   * any read gives. `time` / `engine`: this computer ran out of time or its engine failed, so the
   * text is short of what the document holds and a later read may give more (`readAgainReason`).
   */
  recognitionStopped?: 'pages' | 'time' | 'engine'
  /** The recognised text came from this computer's saved results (nothing was recognised now). Not saved with the item. */
  recognizedEarlier?: boolean
  byteLength: number
  /** Addresses found in an HTML document's markup. */
  links?: CourseLink[]
}

/**
 * Reads a document's bytes into its whole text (portal/documents/document-reader.ts). Never throws: a
 * document it cannot read comes back with `quality: 'unreadable'` or `'empty'`.
 */
export type DocumentReader = (
  bytes: Buffer,
  nameOrMime: string,
  /**
   * `recognizeText: false` skips local text recognition of scanned pages (default: on).
   * `onPages(done, of)`: while scanned pages are recognised — (0, of) when recognition begins, then
   * after each page. Not called for a document with nothing to recognise or a saved result.
   */
  opts?: { signal?: AbortSignal; baseUrl?: string; recognizeText?: boolean; onPages?: (done: number, of: number) => void }
) => Promise<DocumentText>

/**
 * Where a course-first read is, for the student's progress line (principle 11). Counts are the
 * read's own lists, never estimates: `index` of `total` items of the phase being read (the
 * assignment's own documents, then its picks, then the course so far, then outside pages).
 */
export type CourseReadProgress =
  | { kind: 'tree' }
  | { kind: 'document'; title: string; index: number; total: number; again?: 'stopped-early' | 'older-reader' }
  | { kind: 'pages'; title: string; index: number; total: number; page: number; pageTotal: number; again?: 'stopped-early' | 'older-reader' }

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The connector interface
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface PortalFetchResult {
  ok: boolean
  /** HTTP status; 0 when the request could not be made. */
  status: number
  mime: string
  bytes: Buffer | null
  finalUrl?: string
  error?: string
}

/**
 * The student's signed-in tab as a read-only HTTP client. The only operation is GET of an address
 * on the portal's own site; there is no way to send a body or another method through it.
 * Live: the signed-in browser tab. Eval: answers from a saved course snapshot, no network.
 */
export interface PortalFetch {
  get(url: string, signal: AbortSignal): Promise<PortalFetchResult>
}

export interface CourseSourceContext {
  fetch: PortalFetch
  readDocument: DocumentReader
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
}

export interface CourseItemContent {
  nodeId: string
  doc: DocumentText
  /**
   * The reader version that produced `doc` (DOCUMENT_READER_VERSION), set when the item is saved.
   * A saved result an older reader could not read well (`isStaleRead`) is read again once: the
   * newer one may read it.
   */
  readerVersion?: number
  /**
   * Times this item was read again because its text recognition stopped early (`time` / `engine`).
   * At most RECOGNITION_READ_AGAIN_MAX: a computer too slow for the document keeps what it read.
   */
  readAgain?: number
  /**
   * Set by a reader that learns what an item is only when it opens it (the generic outline reader:
   * a table of contents lists a quiz, a to-do list and a reading alike): the page turned out to be
   * something the student does, not something that teaches. `doc` is still the page's text (an
   * activity's own page holds its instructions); it is never packed as course material.
   */
  activity?: CourseActivityKind
}

/** The kinds of course item a student acts on (`CourseNodeKind` without containers, documents and links). */
export type CourseActivityKind = 'assignment' | 'discussion' | 'quiz' | 'tool' | 'checklist'

/** Reads again of a document whose text recognition stopped early, at most (then it is kept as it is). */
export const RECOGNITION_READ_AGAIN_MAX = 1

/**
 * Why a saved item is read again, or null when it is kept: an older reader could not read it
 * (`isStaleRead`), or its text recognition stopped early on this computer and it has not yet been
 * read again RECOGNITION_READ_AGAIN_MAX times. The page limit (`pages`) is not a reason: every read
 * stops there.
 */
export function readAgainReason(item: CourseItemContent): 'older-reader' | 'stopped-early' | null {
  if (isStaleRead(item)) return 'older-reader'
  const stopped = item.doc?.recognitionStopped
  if ((stopped === 'time' || stopped === 'engine') && (item.readAgain ?? 0) < RECOGNITION_READ_AGAIN_MAX) return 'stopped-early'
  return null
}

/**
 * 2: scanned PDFs go through local text recognition (portal/documents/text-recognition.ts).
 * 3: a scan whose only text layer is page furniture (a stamp on every page) is recognised too.
 */
export const DOCUMENT_READER_VERSION = 3

/** Text per page below this, in a saved PDF of three or more pages, is thin enough to try again. */
const THIN_PDF_CHARS_PER_PAGE = 600

/**
 * A saved read worth doing again with the current reader: made by an older one, and either a scan
 * it could not read or a PDF it read almost nothing from for its length (what a stamp-only text
 * layer over page pictures looks like once saved). Everything else is kept as saved.
 */
export function isStaleRead(item: CourseItemContent): boolean {
  if ((item.readerVersion ?? 1) >= DOCUMENT_READER_VERSION) return false
  const doc = item.doc
  if (!doc) return false
  if (doc.quality === 'scanned') return true
  const pages = doc.pages ?? 0
  return doc.kind === 'pdf' && pages >= 3 && doc.text.length / pages < THIN_PDF_CHARS_PER_PAGE
}

export interface CourseSource {
  /** Short lower-case id, e.g. `d2l`. Saved with every tree it reads. */
  readonly id: string
  /**
   * Whether this connector is the one for a course at this address. Decided from the address's
   * shape alone (no request); `listCourse` returning null is the real answer when the shape lies.
   */
  canServe(courseUrl: string): boolean
  /** The whole course as a tree. null when it could not be read (the caller falls back). */
  listCourse(course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<CourseTree | null>
  /** One readable node's content, whole. null when it could not be fetched. */
  readItem(tree: CourseTree, node: CourseNode, ctx: CourseSourceContext): Promise<CourseItemContent | null>
  /**
   * Optional: what the student has to hand in, from the course's own data, with what the portal
   * says about the student's state of each item when it says it. A connector without it is served
   * by the generic list over its tree (portal/course/course-due-list.ts `dueItemsFromTree`), which
   * knows dates but not states. `tree` is a tree this connector has just read, when the caller has
   * one (no second read). null when the course could not be read. GET only, like everything here.
   */
  listDue?(course: { name: string; courseUrl: string }, ctx: CourseSourceContext, tree?: CourseTree): Promise<CourseDueItem[] | null>
  /**
   * Optional: the course an item belongs to, for a class the portal's home page names only through
   * its work (no link to the course there): the course's address as `canServe` takes it, worked out
   * from the address of one of the class's items. The address's shape decides whether this connector
   * knows the item (no request when it does not); then at most one GET of the item's own plain
   * information page, never an address that opens a hand-in form or starts anything, whatever
   * parameters the given address carries. null when the shape is not this portal's or the page does
   * not name its course.
   */
  courseOfItem?(itemUrl: string, ctx: CourseSourceContext): Promise<string | null>
  /**
   * Optional, for checks only (never the checklist): a second, independent record the portal keeps
   * of the student, to compare `listDue`'s states with — which of these items it can speak for
   * (`known`) and which of those carry a result of the student's own (`withResult`: a grade entry).
   * A result is not proof of work handed in (an instructor can enter one for missed work), so it
   * never decides what is listed. null when it cannot be read. GET only.
   */
  dueEvidence?(
    course: { name: string; courseUrl: string },
    ctx: CourseSourceContext,
    items: CourseDueItem[]
  ): Promise<{ known: string[]; withResult: string[] } | null>
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// What is due (the checklist from course data)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Node kinds a student hands work in to. A self-tracking list (`checklist`) is never one. */
export const DUE_ACTIVITY_KINDS: ReadonlySet<CourseNodeKind> = new Set<CourseNodeKind>(['assignment', 'discussion', 'quiz', 'tool'])

/**
 * One activity of the course the student hands work in to, as the course's own data states it.
 * Facts only: no judgement (importance, lane) is ever set here.
 */
export interface CourseDueItem {
  /** The activity's `CourseNode.id` (`<kind>:<portal id>`): the same on every read of the course. */
  id: string
  kind: CourseNodeKind
  title: string
  /** The address the student opens (`CourseNode.url`), and the other addresses of the same item. */
  url?: string
  altUrls?: string[]
  /** ISO 8601, when the course data gives a due date. */
  dueAt?: string
  /** Hidden from students or not yet released. */
  hidden?: boolean
  /** The portal says the student has completed it. Absent: the portal says nothing. */
  done?: boolean
  /** The portal says the student is exempt from it. */
  exempt?: boolean
  /**
   * Whether the portal still takes work for it: false once its last date for hand-ins has passed
   * (`closesAt`), true when the portal gives that date and it is ahead or says there is none.
   * Absent: the portal says nothing.
   */
  canSubmit?: boolean
  /** The portal's last date for hand-ins (ISO 8601), when it gives one. */
  closesAt?: string
  /** How the work is handed in (`CourseNode.handIn`, or the node's kind for a discussion or quiz). */
  handIn?: CourseHandIn[]
  /** For a file hand-in: the file types the portal takes (lower case, no dot), when it lists them. */
  handInFileTypes?: string[]
  /** Connector that supplied the per-student state; absent for the generic list (no states). */
  stateFrom?: string
  /** The grade the instructor gave, when the portal's data holds one (Study reads it back). */
  result?: { earned: number; possible: number; gradedAt?: string; feedback?: string }
}

/**
 * The student's state of an item as the portal gives it: `done` / `exempt` when it says so, `open`
 * when its per-student data holds the item and says neither, `unknown` when it says nothing.
 */
export type CourseDueState = 'open' | 'done' | 'exempt' | 'unknown'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Place and select (portal/course/course-select.ts) — pure, no I/O, no model
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The assignment as the checklist and its own page give it. */
export interface AssignmentRef {
  title: string
  /** The address the checklist item opens. */
  url: string
  /**
   * Other addresses the same assignment is known by: the page the checklist listed when `url` is
   * where the run has moved since (an outside tool the assignment opened in its own tab).
   */
  altUrls?: string[]
  itemType?: string
  /** The assignment page's text ('' when the page has none). */
  pageText: string
  /**
   * The assignment page's own title (the document title), when it could be read. The checklist may
   * know a task under another title and address than the course's table of contents does (an entry
   * of a to-do list, a hand-in form): the page it opens is then found in the course by its title.
   */
  pageTitle?: string
  /**
   * Text of the assignment's own instruction documents in the course, once they have been read (an
   * assignment handed out as a file). Trusted like a description: what it names is named.
   * Selection runs a second time with it, so material named inside such a document is found.
   */
  instructionsText?: string
  /**
   * Documents of the course whose concepts the task covers, best first: what the Course Model's links
   * and concepts say it is about (portal/course-model/course-model.ts `coverageOf`). Picked as the unit's
   * material is, after it. Absent or empty when the model knows nothing of the task: selection is then
   * exactly what it was without a model.
   */
  coveredNodeIds?: string[]
  /** Every link of the assignment's own page; one marked `chrome` (a menu, the page's footer, an editor's bar) is never an outside source. */
  pageLinks?: Array<CourseLink & { chrome?: boolean }>
  isDeliverable: boolean
  /**
   * Text of the portal's account menu (the container around its sign-out control, hidden parts
   * included). The signed-in student's name is in it; used only to find the student's own part
   * when the course splits the class (student-share.ts). Never logged.
   */
  accountMenuText?: string
}

/** Why a node was picked. Also the order sources are packed in, first to last. */
export type CoursePickRole =
  /** The assignment's own node, or the node its page stands for. */
  | 'instructions'
  /** The description of the module/week the assignment sits in. */
  | 'unit-instructions'
  /** Instructions of an earlier item of the same series, when this one's own text is thin. */
  | 'series-instructions'
  | 'rubric'
  /** A document the instructions name (by title, number, author or link). */
  | 'named'
  /** Material in the assignment's own module/week. */
  | 'unit-material'
  /** The course syllabus. */
  | 'syllabus'
  /**
   * Teaching material of the course up to the assignment's place in it (`CourseSelection.courseSoFar`).
   * Never a pick: read and packed last, only when the assignment has no teaching unit of its own
   * or its package holds almost no material.
   */
  | 'course-material'

export const PICK_ROLE_ORDER: CoursePickRole[] = [
  'instructions',
  'unit-instructions',
  'series-instructions',
  'rubric',
  'named',
  'unit-material',
  'syllabus'
]

export interface CoursePick {
  nodeId: string
  role: CoursePickRole
  /** Which part of the node is wanted: the text carried by the tree, or the item's content. */
  part: 'description' | 'content'
  /** One plain sentence for the log, e.g. "same module as the assignment". */
  reason: string
}

export interface CoursePlacement {
  /** The assignment's own node, when the tree has one. */
  nodeId: string | null
  /** The module/week it belongs to. */
  moduleId: string | null
  /**
   * How it was placed: `address` (the node's address is the assignment's), `title` (same item
   * title), `page-title` (the one item listed under the title of the page the assignment opens),
   * `number` (a week/module/chapter/unit number shared with a module), `none`.
   */
  how: 'address' | 'title' | 'page-title' | 'number' | 'none'
}

export interface CourseSelection {
  placement: CoursePlacement
  /** In packing order (`PICK_ROLE_ORDER`, then tree order). No node/part twice. */
  picks: CoursePick[]
  /**
   * Outside addresses the instructions point at (a post board, a shared document). They are read
   * through the browser, not the connector: page text → the same page in a visible tab → a
   * screenshot read → ask the student (AGENTS.md, Generalization rule).
   */
  outsideLinks: Array<CourseLink & { fromNodeId: string }>
  /**
   * The course items the instructions NAME (by link, by title or a part of a listed title, by
   * author and year), whatever role they were picked under, in tree order. Not the assignment's own
   * instruction items, and not items reached only through a unit number ("Week 3"). `href` is set
   * for a named link item: the outside address it was listed under in `outsideLinks`.
   */
  named: Array<{ nodeId: string; title: string; why: string; href?: string }>
  /**
   * The course so far: the documents of the course's counted units (weeks, modules, units) up to
   * the assignment's place in the course, nearest unit first — or of every counted unit when its
   * place cannot be told (`upTo` null). None of them is a pick. `courseLevel` is true when the
   * assignment has no unit of its own with documents and its instructions name no unit: a paper, a
   * final project, a whole-course discussion. The packer gives these the room that is left
   * (course-first-grounding.ts), whole documents only. `topicShare` scores the documents whose own
   * or unit's title carries words of the assignment's instructions (rarer in the course's titles
   * counts more; absent = none): the room goes to them first.
   */
  courseSoFar: { nodeIds: string[]; upTo: number | null; courseLevel: boolean; topicShare?: Record<string, number> }
}

/**
 * A package with less course material than this (about half a page) has a unit that teaches
 * nothing readable — a workshop or review week, a lecture that is only a video — so the assignment
 * draws on the course so far.
 */
export const COURSE_THIN_MATERIAL_CHARS = 1_500

/** Most documents of the course so far read anew in one run (saved ones are free). */
export const COURSE_SO_FAR_MAX_NEW_READS = 40

/**
 * Course items read at the same time (fetch and read; scanned pages then share the recognition
 * engines, text-recognition.ts). Results are used in the selection's order whatever order they
 * finish in, so the package is the same as reading one at a time.
 */
export const COURSE_READ_CONCURRENCY = 3

/**
 * Reads kept at most, running or ended and waiting for their turn in the reading order: a long
 * scan at the head of the order does not stop the next items from being read (their text is held
 * until it is their turn; a course's documents are small next to this).
 */
export const COURSE_READ_AHEAD_MAX = 12

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The package
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Room for course material in one model request, in characters. Measured, not assumed
 * (docs/quality/benchmark.md "Model use"): the free key allows 250,000 input tokens a minute on
 * each model (read 2026-12-12 from the provider's own refusal of an oversized request). The working
 * budget is 100,000 tokens a call at 4 characters a token, so that the two calls of one assignment
 * that carry the package fit in one minute; this leaves a fifth of a call for the prompt, the page
 * and the requirement list.
 */
export const COURSE_PACKAGE_CHAR_BUDGET = 320_000

/**
 * A source that does not fit whole in what is left of the budget is not cut blindly: sources of a
 * later role are dropped first; a single source larger than what is left is given as whole pages
 * spread over the document (start, middle, end) with a line saying how much was left out.
 */
export const COURSE_PACKAGE_MIN_SOURCE_CHARS = 4_000

/** A saved tree older than this is read again before it is used (new items get posted). */
export const COURSE_TREE_MAX_AGE_MS = 12 * 60 * 60 * 1000

/**
 * The head line of one source inside the `<course_materials course="…">` block. Same shape as
 * course-model/source-store.ts `formatContextBlock`, which the prompt builders and the eval's package
 * reader (eval/package-blocks.ts) already understand.
 */
export function sourceHeadLine(n: number, kind: string, title: string): string {
  return `[Source ${n} | ${kind}] ${title}`
}

/**
 * The head-line kind of what the student wrote or starred while studying the course
 * (portal/study/study-grounding.ts). It is the student's own, not a course source: never offered
 * as something to cite and never counted as a reference that was sent.
 */
export const STUDENT_NOTES_SOURCE_KIND = 'student-notes'

/** Kind labels used in head lines by the course-first package. */
export type CoursePackageSourceKind = 'instructions' | 'rubric' | 'syllabus' | 'reading' | 'slides' | 'transcript' | 'board'

export interface CoursePackageSource {
  title: string
  sourceKind: CoursePackageSourceKind
  nodeId?: string
  role: CoursePickRole | 'outside'
  chars: number
  /** False when the budget rule above left part of it out. */
  whole: boolean
}

/**
 * What the course-first path hands the writer. `block` and `sources` are what
 * `ReactiveGroundingResult` carries, so the callers of the old lookup take it unchanged.
 */
export interface CourseFirstResult {
  block: string
  sources: Array<{ title: string; sourceKind: string }>
  fetchedCount: number
  placement: CoursePlacement
  packed: CoursePackageSource[]
  /**
   * The instructions found in the course for this assignment (its own node, its unit, its series),
   * as plain text. Callers use it where they would use the assignment page's text: to recognise the
   * kind of task when the page itself says almost nothing, and to list the requirements.
   */
  instructionsText: string
  /** Picks that could not be given: not readable, over budget, scanned with no text. */
  left: Array<{ title: string; role: CoursePickRole | 'outside'; why: string; nodeId?: string }>
  /**
   * Every course item the instructions name (`CourseSelection.named`) and whether it reached the
   * writer: `whole`, `part` (a spread extract inside the size budget), `none` (with `why`, from the
   * `left` reasons), or `no-text` (the course holds nothing readable for it: no file, no text, no
   * link). The scorecard's ground stage reads this (quality/scorecard.ts).
   */
  named: CourseNamedItem[]
  /**
   * Packed sources that are course MATERIAL (readings, slides, unit material, named items, outside
   * pages and boards), as opposed to instruction-type sources (instructions, unit or series
   * instructions, rubric, syllabus, the student-share note).
   */
  materialSources: number
  /**
   * Set when the instructions point at a question that could not be read anywhere. The caller asks
   * the student for it instead of writing without one (portal/writing/question-ask.ts). Set the same way when
   * the student has already given the question (it is packed first then, and the caller writes).
   */
  missingQuestion?: { where: string }
}

export type CourseNamedPresence = 'whole' | 'part' | 'none' | 'no-text'

export interface CourseNamedItem {
  title: string
  /** How the instructions name it, e.g. "The instructions name it by title." */
  how: string
  presence: CourseNamedPresence
  /** Why it is not in the package (presence `none` / `no-text`). */
  why?: string
}

/** Roles whose sources are instructions about the task, not course material. */
export const INSTRUCTION_TYPE_ROLES: ReadonlySet<CoursePickRole | 'outside'> = new Set<CoursePickRole | 'outside'>([
  'instructions',
  'unit-instructions',
  'series-instructions',
  'rubric',
  'syllabus'
])

/** Reads an outside page through the browser (the reading ladder). Injected by the caller. */
export type OutsidePageReader = (
  link: CourseLink,
  signal: AbortSignal,
  /**
   * `documentOnly`: read the address as a document (a file, a shared-document link) or not at all —
   * no tab is opened. For reads made in number (every earlier week's deck), where a tab each would
   * take over the student's browser.
   */
  opts?: { documentOnly?: boolean }
) => Promise<{ title: string; text: string; how: 'text' | 'visible-tab' | 'screenshot' } | null>

/**
 * A page of the course often only points at its document: a week's page holding a line of text and
 * a link or frame to the lecture deck on a document host. At most this many documents are read for
 * one page.
 */
export const PAGE_DOCUMENT_LINKS_MAX = 3
