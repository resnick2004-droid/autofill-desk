/**
 * Course-first grounding (portal/course/course-source.ts, docs/archive/roadmap-2026-12-13.md R2): read the course once as a
 * tree, place the assignment in it, select by rule what it needs (portal/course/course-select.ts), read each
 * pick whole, keep only real text, and pack the sources whole inside a measured budget into the same
 * `<course_materials course="…">` block the prompt builders and the eval's package reader already
 * understand (course-model/source-store.ts formatContextBlock, eval/package-blocks.ts).
 *
 * No model request is spent here. Returns null when no connector serves the course or no tree can be
 * had (the caller then uses the click-navigation lookup). Never throws.
 */
import {
  DOCUMENT_READER_VERSION,
  INSTRUCTION_TYPE_ROLES,
  readAgainReason,
  RECOGNITION_READ_AGAIN_MAX,
  COURSE_PACKAGE_CHAR_BUDGET,
  COURSE_PACKAGE_MIN_SOURCE_CHARS,
  COURSE_READ_AHEAD_MAX,
  COURSE_READ_CONCURRENCY,
  COURSE_SO_FAR_MAX_NEW_READS,
  COURSE_THIN_MATERIAL_CHARS,
  COURSE_TREE_MAX_AGE_MS,
  PAGE_MARK_RE,
  sourceHeadLine,
  type AssignmentRef,
  type CourseFirstResult,
  type CourseItemContent,
  type CourseLink,
  type CourseNamedItem,
  type CourseNode,
  type CoursePackageSource,
  type CoursePackageSourceKind,
  type CoursePick,
  type CoursePickRole,
  type CourseReadProgress,
  type CourseSelection,
  type CourseSource,
  type CourseSourceContext,
  type CourseTree,
  type OutsidePageReader,
  PAGE_DOCUMENT_LINKS_MAX
} from './course-source'
import {
  ACTIVITY_NODE_KINDS,
  ASSIGNMENT_PAGE_ID,
  MAX_OUTSIDE_LINKS,
  activityHandoutOf,
  carriedOutsideAddress,
  isOutsideMaterialLink,
  selectForAssignment
} from './course-select'
import { isDocumentAddress } from '../documents/document-extractor'
import type { TreeStore } from '../course-model/tree-store'
import { looksLikeGarbledText, looksLikeViewerChrome } from '../course-model/source-store'
import {
  addressedLines,
  findPeopleLists,
  identityCandidatesFromMenu,
  identityCandidatesFromPage,
  resolveListShare,
  resolveStudentShare,
  shareOfText, OTHERS_SHARE_MARK, OWN_SHARE_MARK, STUDENT_SHARE_NOTE_TITLE } from './student-share'
import { cleanStudentQuestion, STUDENT_QUESTION_TITLE, studentQuestionInstructionsLine } from '../writing/question-ask'

type Role = CoursePickRole | 'outside'

/**
 * Packing rank: instruction roles, the rubric, boards (the question), then the syllabus, then the
 * material. The syllabus is one bounded document that holds the course's rules for the task (length,
 * format, grading); readings are unbounded — one scanned chapter can be a third of the budget — so
 * the rules are placed before them and the material shares what is left.
 */
function packRank(role: Role, kind: CoursePackageSourceKind): number {
  switch (role) {
    case 'instructions':
      return 0
    case 'unit-instructions':
      return 1
    case 'series-instructions':
      return 2
    case 'rubric':
      return 3
    case 'named':
      return 5
    case 'unit-material':
      return 7
    case 'syllabus':
      return 4.5
    case 'course-material':
      return 8
    case 'outside':
      return kind === 'board' ? 4 : 6
  }
}

interface Candidate {
  title: string
  role: Role
  kind: CoursePackageSourceKind
  nodeId?: string
  text: string
  order: number
  /** The text of the link that led here, and the page's host (outside pages only). */
  linkText?: string
  host?: string
  /** Set when the course splits the class and this source is one student's part (student-share.ts). */
  share?: 'own' | 'others'
  /** The question the student typed for this task (question-ask.ts): not read from the course. */
  given?: boolean
}

/** Sources of the student's own part come right after the instructions; other students' parts last. */
function shareRank(c: Candidate): number {
  if (c.share === 'others') return 9
  const rank = packRank(c.role, c.kind)
  return c.share === 'own' ? Math.min(rank, 2.5) : rank
}

/**
 * Splits `room` characters among sources of the given sizes: no source gets more than its size,
 * and what a short one does not need goes to the longer ones (the shortest are served first).
 */
export function fairShares(sizes: number[], room: number): number[] {
  const out = sizes.map(() => 0)
  let left = Math.max(0, Math.floor(room))
  const bySize = sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size)
  bySize.forEach(({ size, i }, n) => {
    const share = Math.min(size, Math.floor(left / (bySize.length - n)))
    out[i] = share
    left -= share
  })
  return out
}

function shareTitle(c: Candidate): string {
  return c.share === 'own' ? `${c.title} ${OWN_SHARE_MARK}` : c.share === 'others' ? `${c.title} ${OTHERS_SHARE_MARK}` : c.title
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Text helpers
// ─────────────────────────────────────────────────────────────────────────────────────────────

function oneLine(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim()
}

/** Body text that cannot break the block: no nested material tags, no line that reads as a head line. */
function sanitizeBody(text: string): string {
  return (text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<\/?course_materials\b[^>]*>/gi, '')
    .replace(/^\[Source (\d+) \|/gm, '(Source $1 |')
    .replace(/^\[W(\d+)\]/gm, '(W$1)')
    .trim()
}

function dedupKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Lines of a page as a set, for telling one page reached by two addresses from two pages. */
function lineSet(text: string): Set<string> {
  return new Set(
    text
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((l) => l.length >= 12)
  )
}

/**
 * True when two texts are the same page read twice (an embedded board and its own link, a short
 * address and the long one): nine in ten of the smaller one's lines are in the other. Counters and
 * "3 minutes ago" lines differ between two reads, so the texts are rarely identical.
 */
export function isSamePageText(a: string, b: string): boolean {
  const x = lineSet(a)
  const y = lineSet(b)
  const [small, big] = x.size <= y.size ? [x, y] : [y, x]
  if (small.size < 8 || small.size < big.size * 0.7) return false
  let shared = 0
  for (const l of small) if (big.has(l)) shared++
  return shared / small.size >= 0.9
}

function sourceKindFor(role: CoursePickRole, node: CourseNode, docKind?: string): CoursePackageSourceKind {
  if (role === 'instructions' || role === 'unit-instructions' || role === 'series-instructions') return 'instructions'
  if (role === 'rubric') return 'rubric'
  if (role === 'syllabus') return 'syllabus'
  const name = `${node.title} ${node.fileName || ''}`
  if (docKind === 'pptx' || /\.pptx?\b/i.test(node.fileName || '') || /\b(?:slides?|lecture|deck|powerpoint)\b/i.test(name)) return 'slides'
  if (/\btranscripts?\b/i.test(name)) return 'transcript'
  return 'reading'
}

/** Why a document's text is not material, or null when it is. */
export function qualityProblem(doc: { text: string; quality: string }): string | null {
  const text = (doc.text || '').trim()
  switch (doc.quality) {
    case 'media':
      return 'audio, video or an image with no text'
    case 'empty':
      return 'the document is empty'
    case 'unreadable':
      return 'no readable text could be taken out of the document'
    case 'scanned':
      if (!text) return 'scanned pages with no recognised text'
      break
    case 'text':
      break
    default:
      return 'the document could not be read'
  }
  if (!text) return 'the document has no text'
  if (looksLikeViewerChrome(text)) return 'only the document viewer’s buttons came back, not the document'
  if (looksLikeGarbledText(text)) return 'the text came out as unreadable symbols'
  return null
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The spread extract (a source larger than what is left of the budget)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Splits a piece longer than `max` at lines, then sentences, then spaces. */
function splitUnit(unit: string, max: number): string[] {
  if (unit.length <= max) return [unit]
  for (const sep of [/\n/, /(?<=[.!?])\s+/]) {
    const parts = unit.split(sep).filter((p) => p.trim())
    if (parts.length > 1) return parts.flatMap((p) => splitUnit(p, max))
  }
  const out: string[] = []
  let rest = unit
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max)
    if (cut < max * 0.5) cut = max
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push(rest)
  return out
}

/** Pages (by `[[page N]]` marks) or paragraphs, each kept whole. */
function documentUnits(text: string): { units: string[]; paged: boolean } {
  const lines = text.split('\n')
  const markRe = new RegExp(PAGE_MARK_RE.source)
  if (lines.some((l) => markRe.test(l.trim()))) {
    const pages: string[] = []
    let cur: string[] = []
    for (const l of lines) {
      if (markRe.test(l.trim()) && cur.join('').trim()) {
        pages.push(cur.join('\n').trim())
        cur = []
      }
      cur.push(l)
    }
    if (cur.join('').trim()) pages.push(cur.join('\n').trim())
    return { units: pages, paged: true }
  }
  return { units: text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean), paged: false }
}

/**
 * Whole pages (or paragraphs) from the start, the middle and the end of `text`, in document order,
 * fitting `room` characters including the closing note line. Pure.
 */
export function spreadExtract(text: string, room: number): { body: string; includedChars: number } {
  const total = text.length
  const noteFor = (left: number, unitWord: string): string =>
    `[Extract: ${left.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} characters of this document were left out to fit the size budget; shown are whole ${unitWord} from its start, middle and end.]`
  const noteRoom = noteFor(total, 'passages').length + 1
  const avail = Math.max(0, room - noteRoom)
  const share = Math.floor(avail / 3)
  let { units, paged } = documentUnits(text)
  // Pages larger than a third of the room: fall back to paragraphs and smaller pieces
  if (share > 0 && (units.length === 0 || units.every((u) => u.length + 2 > share))) {
    paged = false
    units = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  }
  if (!paged && share > 0) units = units.flatMap((u) => splitUnit(u, Math.max(200, share - 2)))
  const chosen = new Set<number>()
  let used = 0
  const SEP = 2 // "\n\n" between units
  const take = (i: number, limit: number): boolean => {
    if (i < 0 || i >= units.length || chosen.has(i)) return false
    const cost = units[i].length + SEP
    if (used + cost > limit) return false
    chosen.add(i)
    used += cost
    return true
  }
  // Start
  for (let i = 0; i < units.length && take(i, share); i++) {
    /* keep taking */
  }
  // End
  const startUsed = used
  for (let i = units.length - 1; i >= 0 && take(i, startUsed + share); i--) {
    /* keep taking */
  }
  // Middle, growing out from the centre with what is left
  const mid = Math.floor(units.length / 2)
  for (let d = 0; mid + d < units.length || mid - d >= 0; d++) {
    take(mid + d, avail)
    if (d > 0) take(mid - d, avail)
  }
  const idx = [...chosen].sort((x, y) => x - y)
  const parts: string[] = []
  let includedChars = 0
  for (let k = 0; k < idx.length; k++) {
    if (k > 0 && idx[k] !== idx[k - 1] + 1) parts.push('[…]')
    parts.push(units[idx[k]])
    includedChars += units[idx[k]].length
  }
  const left = Math.max(0, total - includedChars)
  const note = noteFor(left, paged ? 'pages' : 'passages')
  return { body: `${parts.join('\n\n')}${parts.length ? '\n' : ''}${note}`, includedChars }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Missing question
// ─────────────────────────────────────────────────────────────────────────────────────────────

const ANSWER_VERB = String.raw`(?:answer|respond(?:\s+to)?|reply(?:\s+to)?|address|discuss|reflect\s+on|write\s+(?:about|on))`
const POINTS_ELSEWHERE_RES: RegExp[] = [
  /\b(?:your|the)\s+assigned\s+(?:question|prompt)s?\b/i,
  new RegExp(
    String.raw`\b${ANSWER_VERB}\b[^.\n]{0,60}\b(?:question|prompt)s?\b[^.\n]{0,80}\b(?:posted|listed|found|provided|located|linked|available|shared|assigned)\b`,
    'i'
  ),
  new RegExp(
    String.raw`\b${ANSWER_VERB}\b[^.\n]{0,40}\b(?:question|prompt)s?\b[^.\n]{0,40}\b(?:on|in|at|from)\s+(?:the\s+|this\s+)?(?:(?:post|discussion|class|question)\s+)?(?:board|wall|forum|link|linked\s+(?:page|document)|page\s+linked|shared\s+document)\b`,
    'i'
  ),
  new RegExp(String.raw`\b${ANSWER_VERB}\b[^.\n]{0,30}\b(?:question|prompt)\s+(?:of|for)\s+the\s+week\b`, 'i'),
  /\b(?:click|follow|open|use|visit|go\s+to)\b[^.\n]{0,40}\b(?:link|board|wall)\b[^.\n]{0,60}\b(?:question|prompt)s?\b/i
]
const HELP_LINE_RE = /^(?:any|have|got|need|questions|problems|issues|trouble|concerns|stuck)\b|\b(?:email|e-mail|contact|reach out|office hours|let me know|message me)\b/i
const BOARD_WORD_RE = /\b(?:board|wall|forum)\b/i

/** True when the instructions hold a question themselves ("…?" of six words or more, or "Prompt: …"). */
export function instructionsHoldQuestion(text: string): boolean {
  const pieces = (text || '').split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)
  for (const s of pieces) {
    if (s.endsWith('?') && s.split(/\s+/).length >= 6 && !HELP_LINE_RE.test(s)) return true
    const labelled = /^(?:question|prompt|discussion\s+(?:question|prompt))\s*(?:\d+\s*)?[:\-–—]\s*(.+)$/i.exec(s)
    if (labelled && labelled[1].split(/\s+/).length >= 8) return true
  }
  return false
}

/**
 * Set only when confident: the instructions tell the student to answer a question posted or assigned
 * somewhere else, no outside page was read, and the instructions hold no question themselves.
 * `linkOrigins` says where the outside links the selection found came from. Pure.
 */
export function detectMissingQuestion(p: {
  instructionsText: string
  linkOrigins: Array<'assignment' | 'unit' | 'course'>
  outsideReadOk: boolean
}): { where: string } | undefined {
  const text = p.instructionsText || ''
  if (p.outsideReadOk) return undefined
  if (!POINTS_ELSEWHERE_RES.some((re) => re.test(text))) return undefined
  if (instructionsHoldQuestion(text)) return undefined
  const what = BOARD_WORD_RE.test(text) ? 'a post board' : 'a page'
  if (p.linkOrigins.includes('unit')) return { where: `${what} linked from the module` }
  if (p.linkOrigins.includes('assignment')) return { where: `${what} linked from the assignment` }
  if (p.linkOrigins.includes('course')) return { where: `${what} linked in the course` }
  if (/\bassigned\s+(?:question|prompt)/i.test(text)) return { where: 'the question assigned to you, which is not in the course material' }
  return { where: `${what} the instructions mention but do not link` }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The package
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Why a page a reader opened as a unit's material was left out: it turned out to be an activity. */
const ACTIVITY_PAGE_WHY = 'a page the student acts on (a quiz, a to-do list, a hand-in), not course material'

function errText(e: unknown): string {
  return oneLine(e instanceof Error ? e.message : String(e)).slice(0, 60)
}

/**
 * What is saved after an item was read: the new read, counted as a read again when the saved copy's
 * text recognition had stopped early (`again: 'stopped-early'`). A read again that recognised fewer
 * pages than the saved copy, or failed, keeps the saved copy (`earlier`), counted all the same, so
 * the bound holds. Whether this read came from the saved recognition results is not saved.
 */
export function keepAfterRead(
  saved: CourseItemContent | null,
  fresh: CourseItemContent | null,
  again: ReturnType<typeof readAgainReason>
): { item: CourseItemContent | null; earlier: boolean } {
  const count = again === 'stopped-early' ? { readAgain: (saved?.readAgain ?? 0) + 1 } : saved?.readAgain ? { readAgain: saved.readAgain } : {}
  const recognised = (x: CourseItemContent | null): number => x?.doc?.recognizedPages ?? 0
  if (again === 'stopped-early' && saved && (!fresh || (fresh.doc?.recognitionStopped && recognised(fresh) < recognised(saved)))) {
    return { item: { ...saved, ...count }, earlier: true }
  }
  if (!fresh) return { item: null, earlier: false }
  const doc = fresh.doc ? (({ recognizedEarlier: _e, ...rest }) => rest)(fresh.doc) : undefined
  return { item: { ...fresh, ...(doc ? { doc } : {}), ...count }, earlier: false }
}

/**
 * The log line for a scan read by text recognition, in plain words: read whole, stopped at the page
 * limit, or stopped early and read again next time (or already read again and kept as it is).
 * `ownMs` is the read's own time, from its start to its end, never the time it waited for its turn
 * in the reading order. Null for an item that is not a recognised scan.
 */
export function scanReadLine(
  title: string,
  item: CourseItemContent,
  o: { ownMs: number; again: ReturnType<typeof readAgainReason>; keptEarlier?: boolean; fromSaved?: boolean }
): string | null {
  const doc = item.doc
  if (!doc?.recognizedPages) return null
  const done = doc.recognizedPages
  const of = doc.imagePages ?? done
  const secs = `${Math.round(o.ownMs / 1000)} s`
  const why = o.again === 'stopped-early' ? ', read again because it stopped early last time' : o.again === 'older-reader' ? ', read again because an older version could not read it' : ''
  const head = `“${title}” is a scan${why}`
  if (o.keptEarlier) {
    return `${head}: this read got no further, so the earlier ${done} of ${of} page(s) are kept as they are (${secs})`
  }
  if (o.fromSaved) {
    const limit = doc.recognitionStopped === 'pages' ? `, stopped at the page limit (${done} of ${of} pages)` : ''
    return `${head}: its text was recognised earlier on this computer and taken from there${limit} (${secs}); saved, so it is not done again`
  }
  const stop = doc.recognitionStopped
  if (stop === 'pages') {
    return `${head}: stopped at the page limit (${done} of ${of} pages) by text recognition on this computer (${secs}); saved, so it is not done again`
  }
  if (stop === 'time' || stop === 'engine') {
    const cause = stop === 'time' ? 'ran out of time' : 'the text recognition engine failed'
    const next =
      (item.readAgain ?? 0) < RECOGNITION_READ_AGAIN_MAX
        ? 'saved for now and will be read again next time'
        : 'already read again, so it is kept as it is'
    return `${head}: stopped early (${cause}) after ${done} of ${of} pages (${secs}); ${next}`
  }
  return `${head}: read whole, ${done} page(s) by text recognition on this computer (${secs}); saved, so it is not done again`
}

export async function gatherCourseFirstContext(p: {
  course: { name: string; courseUrl: string }
  assignment: AssignmentRef
  sources: CourseSource[]
  ctx: CourseSourceContext
  store: TreeStore
  readOutside?: OutsidePageReader
  now?: () => number
  budgetChars?: number
  /**
   * The question this task answers, given by the student after an earlier run could not read it
   * (portal/writing/question-ask.ts). Packed first, marked as the student's; never part of the instructions
   * the missing-question decision reads, so that decision is the same with or without it.
   */
  studentQuestion?: string
  /**
   * Which documents of this tree hold the concepts the task covers, best first (the Course Model,
   * portal/course-model/course-model.ts `coveredNodeIds`). They are picked as the unit's material is. Absent, or
   * an empty answer, or a failure: the selection is exactly what it is without a model.
   */
  covers?: (tree: CourseTree) => Promise<string[]> | string[]
  /** Where the read is, for the student's progress line. Reported only: nothing read changes with it. */
  onProgress?: (where: CourseReadProgress) => void
}): Promise<CourseFirstResult | null> {
  const log = (level: 'info' | 'warn', msg: string): void => {
    try {
      p.ctx.onLog?.(level, `[course-first] ${msg}`)
    } catch {
      /* a logger must never break grounding */
    }
  }
  const progress = (where: CourseReadProgress): void => {
    try {
      p.onProgress?.(where)
    } catch {
      /* a progress line must never break grounding */
    }
  }
  /** Reads started ahead and not used when the read ends: stopped, never saved. */
  const unused: Array<() => void> = []
  try {
    return await gather(p, log, progress, unused)
  } catch (e) {
    log('warn', `stopped on an unexpected error (${errText(e)}); the older lookup will be used`)
    return null
  } finally {
    for (const stop of unused) stop()
  }
}

async function gather(
  p: Parameters<typeof gatherCourseFirstContext>[0],
  log: (level: 'info' | 'warn', msg: string) => void,
  progress: (where: CourseReadProgress) => void,
  unused: Array<() => void>
): Promise<CourseFirstResult | null> {
  const now = p.now ?? Date.now
  const budget = Math.max(0, Math.floor(p.budgetChars ?? COURSE_PACKAGE_CHAR_BUDGET))
  const courseName = p.course.name

  // ── 1. The reader and the tree: every reader that serves the address, in order, until one
  // gives a tree (the connectors first, then the generic outline reader). A saved tree is used
  // only with the reader that wrote it, and a fresh one only when no earlier reader gives a tree.
  const serving = p.sources.filter((s) => {
    try {
      return s.canServe(p.course.courseUrl)
    } catch {
      return false
    }
  })
  if (serving.length === 0) {
    log('info', 'no course reader serves this portal; the older lookup will be used')
    return null
  }
  const saved = p.store.loadTree(courseName)
  const writer = saved ? serving.find((s) => s.id === saved.sourceId) : undefined
  let found: { source: CourseSource; tree: CourseTree } | null = null
  for (const [i, candidate] of serving.entries()) {
    if (saved && candidate === writer && now() - saved.readAt < COURSE_TREE_MAX_AGE_MS) {
      found = { source: candidate, tree: saved }
      log('info', `using the saved course tree (${saved.nodes.length} items, read ${Math.round((now() - saved.readAt) / 60000)} min ago)`)
      break
    }
    let fresh: CourseTree | null = null
    progress({ kind: 'tree' })
    try {
      fresh = await candidate.listCourse(p.course, p.ctx)
    } catch (e) {
      log('warn', `reading the course tree failed (${errText(e)})`)
    }
    if (fresh && Array.isArray(fresh.nodes)) {
      const read: CourseTree = { ...fresh, courseName, courseUrl: fresh.courseUrl || p.course.courseUrl }
      if (!p.store.saveTree(read)) log('warn', 'the course tree could not be saved on this computer')
      log('info', `read the course tree through ${candidate.id}: ${read.nodes.length} items`)
      found = { source: candidate, tree: read }
      break
    }
    if (p.ctx.signal.aborted) break
    if (i + 1 < serving.length) log('info', `${candidate.id} gave no course tree; trying ${serving[i + 1].id}`)
  }
  if (!found) {
    if (saved && writer) {
      found = { source: writer, tree: saved }
      log('warn', `the course tree could not be read again; using the saved one from ${Math.round((now() - saved.readAt) / 3600000)} h ago`)
    } else {
      log('warn', 'the course tree could not be read and none is saved; the older lookup will be used')
      return null
    }
  }
  const { source, tree } = found

  // ── 2. Place and select
  const byId = new Map(tree.nodes.map((n) => [n.id, n]))
  let fetchedCount = 0
  /**
   * Reads run up to COURSE_READ_CONCURRENCY at a time: the loops below say which items they will
   * need next, in their order and across the phases still to come (`readAhead`), and use each
   * result in that order (`readContent`), so what is saved, counted and packed is what
   * one-at-a-time reading gives. A read that ends starts the next one at once, so a long scan at
   * the head of the order never leaves the other slots idle (finished reads waiting their turn do
   * not hold a slot; at most COURSE_READ_AHEAD_MAX are kept). The item the order waits for is read
   * whatever runs, so it never waits behind reads of later items. A read started early and never
   * used is stopped and its result dropped, unsaved.
   */
  type Started = { promise: Promise<{ item: CourseItemContent | null; error?: unknown }>; stop: () => void; startedAt: number; endedAt?: number }
  const inflight = new Map<string, Started>()
  /** Reads not yet ended. */
  let running = 0
  /** The items the loops will read next, in order; each part may start at most `mayStart` reads. */
  let plan: Array<{ nodes: Array<CourseNode | undefined>; mayStart: number }> = []
  let closed = false
  const needsRead = new Map<string, boolean>()
  /** Items read in this run: kept as read until the next run, whatever their text recognition did. */
  const readHere = new Set<string>()
  /**
   * Whether the item has to be fetched: nothing saved, a scan an older reader saved unread, or a scan
   * whose text recognition stopped early here and has not been read again yet (`readAgainReason`).
   */
  const mustFetch = (node: CourseNode): boolean => {
    let v = needsRead.get(node.id)
    if (v === undefined) {
      const saved = p.store.loadItem(courseName, node.id)
      v = !saved || (!readHere.has(node.id) && readAgainReason(saved) !== null)
      needsRead.set(node.id, v)
    }
    return v
  }
  /** The item the student's progress line follows: the one the reading order is waiting for. */
  let following: { nodeId: string; title: string; index: number; total: number; again?: 'stopped-early' | 'older-reader' } | null = null
  const lastPages = new Map<string, { page: number; pageTotal: number }>()
  const reportPages = (nodeId: string): void => {
    const pg = lastPages.get(nodeId)
    if (pg && following && following.nodeId === nodeId) {
      const again = following.again ? { again: following.again } : {}
      progress({ kind: 'pages', title: following.title, index: following.index, total: following.total, page: pg.page, pageTotal: pg.pageTotal, ...again })
    }
  }
  const startRead = (node: CourseNode): Started => {
    const already = inflight.get(node.id)
    if (already) return already
    const stopper = new AbortController()
    const signal = AbortSignal.any([p.ctx.signal, stopper.signal])
    const ctx: CourseSourceContext = {
      ...p.ctx,
      signal,
      readDocument: (bytes, nameOrMime, opts) =>
        p.ctx.readDocument(bytes, nameOrMime, {
          ...opts,
          onPages: (done, of) => {
            lastPages.set(node.id, { page: done, pageTotal: of })
            reportPages(node.id)
          }
        })
    }
    running++
    const started: Started = {
      promise: source.readItem(tree, node, ctx).then(
        (item) => ({ item }),
        (error: unknown) => ({ item: null, error })
      ),
      stop: () => stopper.abort(),
      startedAt: now()
    }
    inflight.set(node.id, started)
    void started.promise.then(() => {
      started.endedAt = now()
      running--
      fillSlots()
    })
    return started
  }
  unused.push(() => {
    // The read is over: nothing more is started, and reads not used are stopped
    plan = []
    closed = true
    for (const r of inflight.values()) r.stop()
    inflight.clear()
  })
  /** Starts reads of the planned items that need one while fewer than COURSE_READ_CONCURRENCY run. */
  const fillSlots = (): void => {
    if (closed || p.ctx.signal.aborted) return
    for (const part of plan) {
      for (const node of part.nodes) {
        if (running >= COURSE_READ_CONCURRENCY || inflight.size >= COURSE_READ_AHEAD_MAX) return
        if (part.mayStart <= 0) break
        if (!node || inflight.has(node.id) || !mustFetch(node)) continue
        startRead(node)
        part.mayStart--
      }
    }
  }
  /**
   * The items the reading order will want next, from the current one on, and those of the phases
   * after it when they are already known (later parts are read early only when the slots are free).
   */
  const readAhead = (...parts: Array<{ nodes: Array<CourseNode | undefined>; mayStart?: number }>): void => {
    plan = parts.map((x) => ({ nodes: x.nodes, mayStart: x.mayStart ?? Infinity }))
    fillSlots()
  }
  /** One item's content: the saved copy, else fetched now and saved whatever its quality. */
  const readContent = async (
    node: CourseNode,
    title: string,
    at?: { index: number; total: number },
    o?: { keepSaved?: boolean }
  ): Promise<CourseItemContent | null> => {
    const saved: CourseItemContent | null = p.store.loadItem(courseName, node.id)
    // A scan an older reader saved unread, or whose text recognition stopped early on this computer,
    // is read again (the second bounded by RECOGNITION_READ_AGAIN_MAX); never twice in one run, and
    // not once the run may read nothing new (`keepSaved`)
    const again = saved && !o?.keepSaved && !readHere.has(node.id) ? readAgainReason(saved) : null
    const againPart = again ? { again } : {}
    if (at) {
      following = { nodeId: node.id, title, index: at.index, total: at.total, ...againPart }
      progress({ kind: 'document', title, index: at.index, total: at.total, ...againPart })
    }
    if ((saved && !again) || p.ctx.signal.aborted) return saved
    const read = inflight.get(node.id) ?? startRead(node)
    reportPages(node.id)
    const got = await read.promise
    inflight.delete(node.id)
    needsRead.delete(node.id)
    readHere.add(node.id)
    if (got.error !== undefined) log('warn', `reading “${title}” failed (${errText(got.error)})`)
    const { item, earlier } = keepAfterRead(saved, got.item, again)
    if (item) {
      if (got.item) fetchedCount++
      // Saved whatever its quality, so an unreadable item is not fetched again while this tree is in use
      if (!p.store.saveItem(courseName, { ...item, nodeId: node.id, readerVersion: DOCUMENT_READER_VERSION })) log('warn', `“${title}” could not be saved on this computer`)
      const line = scanReadLine(title, item, { ownMs: (read.endedAt ?? now()) - read.startedAt, again, keptEarlier: earlier, fromSaved: Boolean(got.item?.doc?.recognizedEarlier) })
      if (line) log('info', line)
    }
    return item
  }
  let coveredNodeIds: string[] = []
  try {
    coveredNodeIds = (await p.covers?.(tree)) ?? []
  } catch (e) {
    log('warn', `the course model could not say what the task covers (${errText(e)}); selecting by the course's own structure`)
  }
  if (coveredNodeIds.length > 0) log('info', `the course model says ${coveredNodeIds.length} document(s) hold the concepts this task covers`)
  const assignmentRef: AssignmentRef = coveredNodeIds.length > 0 ? { ...p.assignment, coveredNodeIds } : p.assignment
  let selection = selectForAssignment(tree, assignmentRef)
  /** What a selection will read: its content picks, then (course-level only) the course so far. */
  const contentNodesOf = (s: CourseSelection): Array<CourseNode | undefined> => s.picks.filter((x) => x.part !== 'description').map((x) => byId.get(x.nodeId))
  const soFarPlanOf = (s: CourseSelection, mayStart: number): { nodes: Array<CourseNode | undefined>; mayStart: number } =>
    s.courseSoFar.courseLevel ? { nodes: s.courseSoFar.nodeIds.map((id) => byId.get(id)), mayStart } : { nodes: [], mayStart: 0 }
  // An assignment handed out as a document: read it first, then select again with its text, so the
  // material it names is found (the first pass could only see titles and descriptions).
  const ownDocs = selection.picks.filter((x) => x.role === 'instructions' && x.part === 'content')
  if (ownDocs.length > 0 && !p.assignment.instructionsText) {
    const texts: string[] = []
    const ownNodes = ownDocs.map((x) => byId.get(x.nodeId))
    // While the handout is read, the first selection's other items are read early: most stay
    // picks after the second selection; one that does not is stopped at the end, unsaved
    const first = selection
    for (const [i, pick] of ownDocs.entries()) {
      const node = byId.get(pick.nodeId)
      if (!node) continue
      readAhead({ nodes: ownNodes.slice(i) }, { nodes: contentNodesOf(first) }, soFarPlanOf(first, COURSE_SO_FAR_MAX_NEW_READS))
      const item = await readContent(node, oneLine(node.title), { index: i + 1, total: ownDocs.length })
      if (item?.doc && !qualityProblem(item.doc)) texts.push(item.doc.text)
    }
    if (texts.length > 0) {
      selection = selectForAssignment(tree, { ...assignmentRef, instructionsText: texts.join('\n\n') })
      log('info', `read the assignment’s own instruction document(s) (${texts.length}) and selected again with what they name`)
    }
  }
  const placedNode = selection.placement.nodeId ? byId.get(selection.placement.nodeId) : undefined
  const unitNode = selection.placement.moduleId ? byId.get(selection.placement.moduleId) : undefined
  log(
    'info',
    `placed by ${selection.placement.how}` +
      (placedNode ? `: “${oneLine(placedNode.title)}”` : '') +
      (unitNode ? ` in “${oneLine(unitNode.title)}”` : '') +
      `; ${selection.picks.length} pick(s), ${selection.outsideLinks.length} outside link(s)`
  )

  // ── 3/4. Read each pick and keep real text
  const left: CourseFirstResult['left'] = []
  const candidates: Candidate[] = []
  const seenText = new Map<string, Candidate>()
  /** Each course item's sources: its own, or the one already in that holds the same text. */
  const candidatesOfNode = new Map<string, Candidate[]>()
  const noteCandidate = (nodeId: string | undefined, c: Candidate | undefined): void => {
    if (!nodeId || !c) return
    candidatesOfNode.set(nodeId, [...(candidatesOfNode.get(nodeId) || []), c])
  }
  let order = 0
  const contentPicked = new Set(selection.picks.filter((x) => x.part === 'content').map((x) => x.nodeId))
  const titleOf = (n: CourseNode, pick: CoursePick): string => {
    const t = oneLine(n.title) || oneLine(n.fileName || '') || 'Untitled item'
    if (pick.part === 'description') {
      if (n.kind === 'module') return `${t} (module description)`
      if (contentPicked.has(n.id)) return `${t} (instructions)`
    }
    return t
  }
  /** Adds a source; returns it, or the source already in that holds the same text. */
  const accept = (c: Omit<Candidate, 'order'>): Candidate | undefined => {
    const k = dedupKey(c.text)
    const same = seenText.get(k)
    if (same) {
      log('info', `“${c.title}” is the same text as a source already in; not repeated`)
      noteCandidate(c.nodeId, same)
      return same
    }
    const samePage = c.role === 'outside' ? candidates.find((o) => o.role === 'outside' && isSamePageText(o.text, c.text)) : undefined
    if (samePage) {
      log('info', `“${c.title}” is a page already read through another address; not repeated`)
      return samePage
    }
    const added: Candidate = { ...c, order: order++ }
    seenText.set(k, added)
    candidates.push(added)
    noteCandidate(c.nodeId, added)
    return added
  }

  // A page that only points at its document (a line of text and a link or frame to the deck on a
  // document host) stands for that document: the documents a read page links are read too.
  const documentLinksOf = (doc: CourseItemContent['doc']): CourseLink[] => {
    if (!doc || doc.kind !== 'html') return []
    const out: CourseLink[] = []
    for (const l of doc.links || []) {
      const href = carriedOutsideAddress((l.href || '').trim(), tree.courseUrl)
      if (!href || !isDocumentAddress(href) || !isOutsideMaterialLink({ text: l.text, href }, tree.courseUrl)) continue
      if (out.some((o) => hrefKey(o.href) === hrefKey(href))) continue
      out.push({ text: oneLine(l.text || ''), href })
      if (out.length >= PAGE_DOCUMENT_LINKS_MAX) break
    }
    return out
  }
  const pageDocLinks: Array<{ text: string; href: string; fromNodeId: string; fromTitle: string }> = []

  const contentPicks = selection.picks.filter((x) => x.part !== 'description')
  const contentNodes = contentPicks.map((x) => byId.get(x.nodeId))
  /** Items whose opened page turned out to be an activity (`CourseItemContent.activity`). */
  const learnedActivities = new Set<string>()
  for (const pick of selection.picks) {
    const node = byId.get(pick.nodeId)
    if (!node) continue
    const title = titleOf(node, pick)
    if (pick.part === 'description') {
      const text = sanitizeBody(node.description || '')
      const problem = qualityProblem({ text, quality: 'text' })
      if (problem) {
        left.push({ title, role: pick.role, why: problem, nodeId: node.id })
        continue
      }
      accept({ title, role: pick.role, kind: sourceKindFor(pick.role, node), nodeId: node.id, text })
      continue
    }
    if (p.ctx.signal.aborted && !p.store.loadItem(courseName, node.id)) {
      left.push({ title, role: pick.role, why: 'stopped before it was read', nodeId: node.id })
      continue
    }
    const at = contentPicks.indexOf(pick)
    // A course-level assignment reads the course so far next: its documents are read early when the
    // picks leave slots free (that phase's own limit on new reads still holds)
    readAhead({ nodes: contentNodes.slice(at) }, soFarPlanOf(selection, COURSE_SO_FAR_MAX_NEW_READS))
    const item = await readContent(node, title, { index: at + 1, total: contentPicks.length })
    if (!item || !item.doc) {
      left.push({ title, role: pick.role, why: 'it could not be fetched from the portal', nodeId: node.id })
      continue
    }
    const problem = qualityProblem(item.doc)
    if (problem) {
      left.push({ title, role: pick.role, why: problem, nodeId: node.id })
      continue
    }
    // A reader that learns what an item is only when it opens it found a page the student acts on
    // (a quiz, a to-do list, a hand-in): instructions when the assignment's own or named by it,
    // never a unit's teaching material
    if (item.activity) {
      learnedActivities.add(node.id)
      if (pick.role === 'unit-material') {
        left.push({ title, role: pick.role, why: ACTIVITY_PAGE_WHY, nodeId: node.id })
        continue
      }
    }
    accept({ title, role: pick.role, kind: sourceKindFor(pick.role, node, item.doc.kind), nodeId: node.id, text: sanitizeBody(item.doc.text) })
    for (const l of documentLinksOf(item.doc)) pageDocLinks.push({ text: l.text, href: l.href, fromNodeId: node.id, fromTitle: title })
  }

  // ── 5. Outside links
  const unitChainIds = new Set<string>()
  for (let m = unitNode; m && !unitChainIds.has(m.id); m = m.parentId ? byId.get(m.parentId) : undefined) {
    if (m.kind === 'module') unitChainIds.add(m.id)
  }
  const originOf = (fromNodeId: string): 'assignment' | 'unit' | 'course' =>
    fromNodeId === ASSIGNMENT_PAGE_ID || fromNodeId === selection.placement.nodeId
      ? 'assignment'
      : unitChainIds.has(fromNodeId)
        ? 'unit'
        : 'course'
  let outsideReadOk = false
  const linkOrigins: Array<'assignment' | 'unit' | 'course'> = []
  // When the instructions split the class, a link is known to be the student's part or another
  // student's before anything is opened (its text carries the list or the list's label). The
  // student's links are read first; other students' are not opened once the split is certain: the
  // student is named with more than a first name, or their own page holds a line written to them.
  const identities = [...identityCandidatesFromMenu(p.assignment.accountMenuText || ''), ...identityCandidatesFromPage(p.assignment.pageText || '')]
  const instructionsSoFar = [
    p.assignment.pageText || '',
    ...candidates.filter((c) => c.role === 'instructions' || c.role === 'unit-instructions' || c.role === 'series-instructions').map((c) => c.text)
  ].join('\n')
  const listShare = resolveListShare(identities, instructionsSoFar)
  const linkShare = new Map(selection.outsideLinks.map((l) => [l, listShare ? shareOfText(l.text, listShare) : undefined] as const))
  const shareOrder = (l: (typeof selection.outsideLinks)[number]): number => (linkShare.get(l) === 'own' ? 0 : linkShare.get(l) === 'others' ? 2 : 1)
  // The documents the read pages point at come after the links the selection listed
  const listedHrefs = new Set(selection.outsideLinks.map((l) => hrefKey(l.href)))
  const fromPages = pageDocLinks.filter((l, i) => !listedHrefs.has(hrefKey(l.href)) && pageDocLinks.findIndex((o) => hrefKey(o.href) === hrefKey(l.href)) === i)
  const pageOf = new Map<{ href: string }, string>(fromPages.map((l) => [l, l.fromTitle] as const))
  const linksInOrder: Array<(typeof selection.outsideLinks)[number]> = [...[...selection.outsideLinks].sort((a, b) => shareOrder(a) - shareOrder(b)), ...fromPages]
  let splitCertain = Boolean(listShare && listShare.strength >= 2)
  let outsideOpened = 0
  /** What became of each outside address: the source it gave, or why nothing came of it. */
  const outsideByHref = new Map<string, { source?: Candidate; why?: string }>()
  const leaveOutside = (link: { href: string }, title: string, why: string): void => {
    left.push({ title, role: 'outside', why })
    outsideByHref.set(hrefKey(link.href), { why })
  }
  for (const link of linksInOrder) {
    const fromPage = pageOf.get(link)
    const origin = originOf(link.fromNodeId)
    // A document a read page points at is not where a question may be posted
    if (!fromPage) linkOrigins.push(origin)
    const pageNode = fromPage ? byId.get(link.fromNodeId) : undefined
    const kind: CoursePackageSourceKind = pageNode ? sourceKindFor('unit-material', pageNode) : origin === 'course' ? 'reading' : 'board'
    // A link whose text is a list of students is named by the list's label, never by the names
    const linkLabel = findPeopleLists(link.text)[0]?.label || oneLine(link.text) || hostOf(link.href) || 'Outside page'
    const label = fromPage ? `${fromPage}: ${linkLabel}` : linkLabel
    if (linkShare.get(link) === 'others' && splitCertain) {
      leaveOutside(link, label, 'assigned to other students; not opened')
      continue
    }
    if (outsideOpened >= MAX_OUTSIDE_LINKS) {
      leaveOutside(link, label, 'over the limit of outside pages for one task')
      continue
    }
    if (!p.readOutside) {
      leaveOutside(link, label, 'outside pages are not read on this path')
      continue
    }
    if (p.ctx.signal.aborted) {
      leaveOutside(link, label, 'stopped before it was read')
      continue
    }
    let page: Awaited<ReturnType<OutsidePageReader>> = null
    outsideOpened++
    following = null
    progress({ kind: 'document', title: label, index: linksInOrder.indexOf(link) + 1, total: linksInOrder.length })
    try {
      const plain: CourseLink = { text: link.text, href: link.href }
      page = await p.readOutside(plain, p.ctx.signal)
    } catch (e) {
      log('warn', `reading the outside page “${label}” failed (${errText(e)})`)
    }
    const text = sanitizeBody(page?.text || '')
    const problem = page ? qualityProblem({ text, quality: 'text' }) : 'the outside page could not be read'
    if (!page || problem) {
      leaveOutside(link, label, problem || 'the outside page could not be read')
      continue
    }
    outsideReadOk = true
    const got = accept({ title: fromPage ? label : oneLine(page.title) || label, role: 'outside', kind, text, linkText: oneLine(link.text), host: hostOf(link.href) })
    // A duplicate of an already-packed source must not consume one of the unique outside-page slots
    if (!got) outsideOpened = Math.max(0, outsideOpened - 1)
    outsideByHref.set(hrefKey(link.href), { source: got })
    if (listShare && linkShare.get(link) === 'own' && addressedLines(text, listShare.identity).length > 0) splitCertain = true
  }

  // ── 5b. The student's own part, when the course splits the class (lists of who gets what, lines
  // written to the student by name). Nothing changes when no split is found.
  const share = resolveStudentShare({
    identities,
    instructions: instructionsSoFar,
    sources: candidates.map((c) => ({
      title: c.title,
      ...(c.linkText ? { linkText: c.linkText } : {}),
      text: c.text,
      isBoard: c.role === 'outside' && c.kind === 'board',
      ...(c.host ? { host: c.host } : {})
    }))
  })
  if (share) {
    candidates.forEach((c, i) => {
      if (share.flags[i]) c.share = share.flags[i]
    })
    candidates.push({ title: STUDENT_SHARE_NOTE_TITLE, role: 'instructions', kind: 'instructions', text: share.note, order: -1 })
    log(
      'info',
      `the course splits the class: ${share.listLabels.length} list(s) name the student, ` +
        `${share.flags.filter((f) => f === 'own').length} source(s) are theirs, ` +
        `${share.flags.filter((f) => f === 'others').length} are other students’, ` +
        `${share.addressed.length} line(s) are written to them by name`
    )
  }

  // ── 5c. The question the student gave for this task (an earlier run could not read it): first of
  //        all, marked as theirs
  const givenQuestion = cleanStudentQuestion(p.studentQuestion)
  if (givenQuestion) {
    candidates.push({ title: STUDENT_QUESTION_TITLE, role: 'instructions', kind: 'instructions', text: sanitizeBody(givenQuestion), order: -2, given: true })
    log('info', `the question the student gave (${givenQuestion.length} chars) goes first`)
  }

  // ── 6. Budget: instruction roles first, then pick order. Sources of one rank that do not all fit
  //       share what is left (each whole or as a spread of its start, middle and end); then stop
  const ordered = [...candidates].sort((a, b) => shareRank(a) - shareRank(b) || a.order - b.order)
  const header = `<course_materials course="${courseName.replace(/"/g, "'")}">\n`
  const footer = `\n</course_materials>`
  let remaining = budget - header.length - footer.length
  const chunks: string[] = []
  const packed: CoursePackageSource[] = []
  let stopped = false
  const packedOf = new Map<Candidate, CoursePackageSource>()
  const headOf = (c: Candidate): string => `${sourceHeadLine(packed.length + 1, c.kind, shareTitle(c))}\n`
  const put = (c: Candidate, body: string, whole: boolean): void => {
    const head = headOf(c)
    const sep = chunks.length > 0 ? 2 : 0
    chunks.push(`${head}${body}`)
    const entry: CoursePackageSource = { title: shareTitle(c), sourceKind: c.kind, ...(c.nodeId ? { nodeId: c.nodeId } : {}), role: c.role, chars: body.length, whole }
    packed.push(entry)
    packedOf.set(c, entry)
    remaining -= sep + head.length + body.length
  }
  /** One source into what is left: whole, else a spread of it. False when nothing of it went in. */
  const putWithin = (c: Candidate, room: number): boolean => {
    if (c.text.length <= room) {
      put(c, c.text, true)
      return true
    }
    const ex = room > 0 ? spreadExtract(c.text, room) : { body: '', includedChars: 0 }
    if (ex.includedChars === 0) return false
    put(c, ex.body, false)
    log('info', `“${c.title}” (${c.text.length} chars) is larger than its share of the budget; gave whole parts from its start, middle and end (${ex.includedChars} chars)`)
    return true
  }
  const leave = (c: Candidate): void => {
    left.push({ title: c.title, role: c.role, why: 'over the size budget', ...(c.nodeId ? { nodeId: c.nodeId } : {}) })
  }
  for (let at = 0; at < ordered.length; ) {
    const rank = shareRank(ordered[at])
    let next = at
    while (next < ordered.length && shareRank(ordered[next]) === rank) next++
    const tier = ordered.slice(at, next)
    at = next
    if (stopped) {
      tier.forEach(leave)
      continue
    }
    // Head lines and separators of the tier, counted as if every member went in
    const overhead = (c: Candidate, i: number): number => (chunks.length + i > 0 ? 2 : 0) + sourceHeadLine(packed.length + i + 1, c.kind, shareTitle(c)).length + 1
    const wholeCost = tier.reduce((sum, c, i) => sum + overhead(c, i) + c.text.length, 0)
    if (wholeCost <= remaining) {
      for (const c of tier) put(c, c.text, true)
      continue
    }
    if (tier[0].share === 'others') {
      // Another student's part is given whole or not at all: a cut piece of it helps nobody
      for (const c of tier) {
        const cost = (chunks.length > 0 ? 2 : 0) + headOf(c).length + c.text.length
        if (cost <= remaining) put(c, c.text, true)
        else left.push({ title: c.title, role: c.role, why: 'assigned to other students; left out for size', ...(c.nodeId ? { nodeId: c.nodeId } : {}) })
      }
      continue
    }
    // The tier does not fit: its members share the room. The last ones are dropped until every
    // one kept gets a useful piece (COURSE_PACKAGE_MIN_SOURCE_CHARS, or all of a shorter source).
    let kept = tier.length
    let shares: number[] = []
    for (; kept > 0; kept--) {
      const members = tier.slice(0, kept)
      const room = remaining - members.reduce((sum, c, i) => sum + overhead(c, i), 0)
      shares = fairShares(members.map((c) => c.text.length), room)
      if (members.every((c, i) => shares[i] >= Math.min(c.text.length, COURSE_PACKAGE_MIN_SOURCE_CHARS))) break
    }
    tier.forEach((c, i) => {
      if (i >= kept || !putWithin(c, shares[i])) leave(c)
    })
    stopped = true
  }

  // ── 6b. The course so far. An assignment with no teaching unit of its own (a paper, a final
  //       project, a whole-course discussion), or one whose package holds almost no material,
  //       draws on what the course has taught up to its place: whole documents only; the ones that
  //       share the assignment's topic first, then the shortest first, so the room that is left
  //       carries as many complete works as it can.
  // Material teaches; an assignment's, discussion's or quiz's own text tells what to hand in
  // … and so does a document named after one of the course's activities (its handout)
  const isMaterial = (s: CoursePackageSource): boolean =>
    !INSTRUCTION_TYPE_ROLES.has(s.role) &&
    s.sourceKind !== 'board' &&
    s.sourceKind !== 'instructions' &&
    !ACTIVITY_NODE_KINDS.has((s.nodeId && byId.get(s.nodeId)?.kind) || '') &&
    !(s.nodeId && learnedActivities.has(s.nodeId)) &&
    !activityHandoutOf(s.title, tree.nodes)
  const materialChars = packed.filter(isMaterial).reduce((sum, s) => sum + s.chars, 0)
  const soFar = selection.courseSoFar
  const wantsCourse = soFar.courseLevel || materialChars < COURSE_THIN_MATERIAL_CHARS
  if (!stopped && wantsCourse && soFar.nodeIds.length > 0 && remaining > COURSE_PACKAGE_MIN_SOURCE_CHARS) {
    const why = soFar.courseLevel ? 'the assignment has no teaching unit of its own' : 'the package holds almost no course material'
    const read: Candidate[] = []
    let newReads = 0
    let unread = 0
    let linkedDocs = 0
    /** Pages opened here that turned out to be activities: not material, and not counted as reads of it. */
    let activityPages = 0
    let activityReads = 0
    const mayReadNew = (): boolean => newReads < COURSE_SO_FAR_MAX_NEW_READS && activityReads < COURSE_SO_FAR_MAX_NEW_READS
    const soFarNodes = soFar.nodeIds.map((id) => byId.get(id))
    const picksRead = contentPicks.length
    for (const [i, id] of soFar.nodeIds.entries()) {
      const node = byId.get(id)
      if (!node) continue
      const saved = Boolean(p.store.loadItem(courseName, node.id))
      if (!saved && (p.ctx.signal.aborted || !mayReadNew())) {
        unread++
        continue
      }
      const title = oneLine(node.title) || oneLine(node.fileName || '') || 'Untitled item'
      const before = fetchedCount
      // Reads started early stay within what may still be read anew
      readAhead({ nodes: soFarNodes.slice(i), mayStart: Math.max(0, COURSE_SO_FAR_MAX_NEW_READS - newReads - inflight.size) })
      const item = await readContent(
        node,
        title,
        { index: picksRead + i + 1, total: picksRead + soFar.nodeIds.length },
        { keepSaved: p.ctx.signal.aborted || !mayReadNew() }
      )
      // A page that turned out to be a quiz, a to-do list or a hand-in teaches nothing: it is not
      // course material, and its read does not use up the reads of material (it has a limit of its own)
      if (item?.activity) {
        if (fetchedCount > before) activityReads++
        activityPages++
        learnedActivities.add(node.id)
        continue
      }
      if (fetchedCount > before) newReads++
      if (!item?.doc || qualityProblem(item.doc)) continue
      const text = sanitizeBody(item.doc.text)
      if (!seenText.has(dedupKey(text))) {
        const c: Candidate = { title, role: 'course-material', kind: sourceKindFor('course-material', node, item.doc.kind), nodeId: node.id, text, order: order++ }
        seenText.set(dedupKey(text), c)
        read.push(c)
      }
      // The documents this page points at (its lecture deck on a document host): read as documents
      // only, never in a tab, and saved with the course like the page itself
      for (const l of documentLinksOf(item.doc)) {
        if (outsideByHref.has(hrefKey(l.href))) continue
        const savedId = `${node.id}\u0000${hrefKey(l.href)}`
        let linked = p.store.loadItem(courseName, savedId)
        if (!linked) {
          if (!p.readOutside || p.ctx.signal.aborted || newReads >= COURSE_SO_FAR_MAX_NEW_READS) {
            unread++
            continue
          }
          newReads++
          const got = await p.readOutside(l, p.ctx.signal, { documentOnly: true }).catch(() => null)
          if (!got?.text) {
            // Not saved: a failed fetch may be a passing fault, so the next run tries again
            unread++
            continue
          }
          linked = { nodeId: savedId, doc: { text: got.text, quality: 'text', kind: 'text', byteLength: got.text.length }, readerVersion: DOCUMENT_READER_VERSION }
          p.store.saveItem(courseName, linked)
        }
        const linkedText = sanitizeBody(linked.doc.text)
        if (qualityProblem({ text: linkedText, quality: linked.doc.quality }) || seenText.has(dedupKey(linkedText))) continue
        const lc: Candidate = {
          title: `${title}: ${l.text || hostOf(l.href) || 'linked document'}`,
          role: 'course-material',
          kind: sourceKindFor('course-material', node),
          nodeId: node.id,
          text: linkedText,
          order: order++,
          linkText: l.text,
          host: hostOf(l.href)
        }
        seenText.set(dedupKey(linkedText), lc)
        read.push(lc)
        outsideByHref.set(hrefKey(l.href), { source: lc })
        linkedDocs++
      }
    }
    let added = 0
    let tooLarge = 0
    // The documents that share the assignment's topic first (course-select.ts `topicShareOf`), in
    // two tiers — those sharing at least half as much as the most, then the others — and the
    // shortest first within a tier: by score alone one long reading would fill the room before
    // the shorter works that share the topic about as much
    const shareOf = (c: Candidate): number => (c.nodeId && soFar.topicShare?.[c.nodeId]) || 0
    const topShare = Math.max(0, ...read.map(shareOf))
    const topic = (c: Candidate): number => (shareOf(c) <= 0 ? 0 : shareOf(c) * 2 >= topShare ? 2 : 1)
    for (const c of [...read].sort((a, b) => topic(b) - topic(a) || a.text.length - b.text.length || a.order - b.order)) {
      const cost = (chunks.length > 0 ? 2 : 0) + headOf(c).length + c.text.length
      if (cost > remaining) {
        tooLarge++
        continue
      }
      put(c, c.text, true)
      noteCandidate(c.nodeId, c)
      added++
    }
    log(
      'info',
      `the course so far (${soFar.upTo === null ? 'every counted unit' : `units up to ${soFar.upTo}`}; ${why}): ${added} whole document(s) added of ${soFar.nodeIds.length} listed` +
        (linkedDocs ? ` and ${linkedDocs} document(s) their pages point at` : '') +
        (tooLarge ? `, ${tooLarge} too large for the room left` : '') +
        (activityPages ? `, ${activityPages} left out as pages the student acts on (quizzes, to-do lists, hand-ins)` : '') +
        (unread ? `, ${unread} not read yet` : '')
    )
  }

  // ── 7. Block
  const block = chunks.length > 0 ? `${header}${chunks.join('\n\n')}${footer}` : ''
  for (const s of packed) log('info', `in: [${s.role}] “${s.title}” — ${s.chars} chars${s.whole ? '' : ' (part)'}`)
  for (const l of left) log(l.why === 'over the size budget' ? 'warn' : 'info', `left out: [${l.role}] “${l.title}” — ${l.why}`)
  log('info', `package: ${packed.length} source(s), ${block.length} of ${budget} chars, ${fetchedCount} item(s) fetched now`)

  // ── 8. A question that lives elsewhere and could not be read
  const instructionsText = [
    p.assignment.pageText || '',
    ...candidates.filter((c) => !c.given && (c.role === 'instructions' || c.role === 'unit-instructions')).map((c) => c.text)
  ].join('\n')
  const missing = detectMissingQuestion({ instructionsText, linkOrigins, outsideReadOk })
  if (missing) log('warn', `the instructions point at a question in ${missing.where} that could not be read; ask the student for it`)

  // ── 9. What the instructions name, and whether each reached the writer (the scorecard's ground
  //       stage reads this, quality/scorecard.ts). Reported only: nothing above changes with it.
  const named: CourseNamedItem[] = selection.named.map((item): CourseNamedItem => {
    const outside = item.href ? outsideByHref.get(hrefKey(item.href)) : undefined
    const sources = item.href ? (outside?.source ? [outside.source] : []) : candidatesOfNode.get(item.nodeId) || []
    const inPackage = sources.map((c) => packedOf.get(c)).filter((x): x is CoursePackageSource => Boolean(x))
    const base = { title: item.title, how: item.why }
    if (inPackage.length > 0) return { ...base, presence: inPackage.every((x) => x.whole) ? 'whole' : 'part' }
    const reasons = item.href ? (outside?.why ? [outside.why] : []) : left.filter((l) => l.nodeId === item.nodeId).map((l) => l.why)
    if (reasons.length > 0) return { ...base, presence: 'none', why: [...new Set(reasons)].join('; ') }
    if (sources.length > 0) return { ...base, presence: 'none', why: 'over the size budget' }
    if (item.href || byId.get(item.nodeId)?.kind === 'link') return { ...base, presence: 'none', why: 'its link is not one the app opens' }
    return { ...base, presence: 'no-text', why: 'the course holds no text for it' }
  })
  const materialSources = packed.filter((s) => !INSTRUCTION_TYPE_ROLES.has(s.role)).length
  for (const x of named) {
    if (x.presence !== 'whole') log(x.presence === 'none' ? 'warn' : 'info', `named by the instructions: “${x.title}” — ${x.presence === 'part' ? 'in part (size budget)' : x.why}`)
  }

  return {
    block,
    sources: packed.map((s) => ({ title: s.title, sourceKind: s.sourceKind })),
    fetchedCount,
    placement: selection.placement,
    instructionsText: [
      ...(givenQuestion ? [studentQuestionInstructionsLine(givenQuestion)] : []),
      ...candidates.filter((c) => !c.given && (c.role === 'instructions' || c.role === 'unit-instructions' || c.role === 'series-instructions')).map((c) => c.text)
    ].join('\n\n'),
    packed,
    left,
    named,
    materialSources,
    ...(missing ? { missingQuestion: missing } : {})
  }
}

/** Key for one outside address (the selection's duplicate-check normalisation). */
function hrefKey(href: string): string {
  return (href || '').trim().split('#')[0].replace(/\/+$/, '').toLowerCase()
}

function hostOf(href: string): string {
  try {
    return new URL(href).hostname
  } catch {
    return ''
  }
}
