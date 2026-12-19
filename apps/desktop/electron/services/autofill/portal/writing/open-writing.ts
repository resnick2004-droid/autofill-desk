/**
 * Open writing in a text box — discussion posts, replies, journal entries, short answers,
 * reflections (goals.md §3: "Draft in place; student reviews & posts").
 *
 * Universal pattern (not tied to any LMS): a writing space often shows no editor until a compose
 * control is clicked ("Start a New Thread", "New post", "Reply", "Add entry"). The page meanwhile
 * carries other inputs (search, pager) that must never receive the post (see
 * non-answer-controls.ts). The handler:
 *   1. recognises a writing task from the checklist item (type/title) plus page vocabulary;
 *   2. when no answer field is visible, finds a *reveal* control with the persist gate, clicks it
 *      (it opens an editor and saves nothing), and re-reads the page until the editor appears —
 *      textarea, contenteditable, rich-text iframe, inside shadow roots — plus a subject/title box;
 *   3. lets the normal solver draft subject + body from the prompt (+ course grounding) and the
 *      normal dom-writer fill them; Review First never clicks Post/Submit/Save;
 *   4. when no editor can be found, still drafts the post, saves it as a file, and says plainly
 *      where the student must paste it.
 *
 * Only labels, roles and control kinds are used — never a site's ids, classes or URLs.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { deliverablesRoot } from '../deliver/deliverables-root'
import { join } from 'node:path'
import type { CourseHandIn, PortalDeliverableSummary } from '@copilot/shared'
import type { DomAnsweredControl, DomFieldDescriptor, DomPageSnapshot } from '../../browser/types'
import { handInRoute } from '../course/hand-in'
import { classifyControl } from '../safety/persist-gate'
import { removeFieldMarker } from '../safety/non-answer-controls'
import type { UniversalActionMap, UniversalNavElement } from '../types'

/**
 * `response`: one written piece typed into the portal's own text box (an assignment handed in as
 * typed text, as the course data states it). Not `short-answer`: that is a set of questions which may
 * mix in choice questions, so its fields are not narrowed to one editor; a typed-text hand-in is one
 * piece, of any length the instructions ask for.
 */
export type OpenWritingKind = 'discussion' | 'journal' | 'short-answer' | 'reflection' | 'reply' | 'response'

export interface OpenWritingTask {
  isWriting: boolean
  kind: OpenWritingKind | null
  reason: string
}

const NOT_WRITING_RE = /\b(quiz|exam|midterm|test|proctored|presentation|slides?|video|recording|upload|dropbox|paper|essay\s+file|project\s+file)\b/i
const META_RE: Array<[OpenWritingKind, RegExp]> = [
  ['discussion', /\b(discussion|discuss|forum|thread|bulletin\s+board|message\s+board|introduce\s+yourself|introductions?\s+post)\b|\bpost(?![-\w])/i],
  ['reply', /\b(reply|replies|respond\s+to\s+(?:a\s+|two\s+|\d+\s+)?(?:classmates?|peers?|posts?))\b/i],
  ['journal', /\b(journal|blog|learning\s+log|diary)\b/i],
  ['reflection', /\b(reflection|reflect|reflective\s+(?:response|writing))\b/i],
  ['short-answer', /\b(short[-\s]answer|written\s+response|free[-\s]response|open[-\s]ended\s+(?:question|response)|writing\s+(?:exercise|assignment|task|prompt|response)|free[-\s]?write)\b/i]
]
const PAGE_WRITING_RE =
  /\b(start\s+a\s+new\s+thread|new\s+thread|create\s+(?:a\s+)?(?:new\s+)?(?:thread|post)|reply\s+to\s+(?:this\s+)?(?:thread|topic|post)|discussion\s+(?:forum|board|topic)|journal\s+entr(?:y|ies)|add\s+(?:an?\s+)?entry|initial\s+post|post\s+your\s+(?:response|answer|reply))\b/i

/** Word kinds that name a typed piece and a post, respectively, when the course data says which it is. */
const TYPED_KINDS: ReadonlySet<OpenWritingKind> = new Set<OpenWritingKind>(['journal', 'reflection'])
const POST_KINDS: ReadonlySet<OpenWritingKind> = new Set<OpenWritingKind>(['discussion', 'reply', 'journal', 'reflection'])

/**
 * Recognise an open-writing task from checklist metadata plus (optionally) the page itself. Pure.
 *
 * When the item carries how the work is handed in (course data, `handIn`), that decides: typed text
 * or a post → open writing (a post is a `discussion` post unless the words name a reply, journal or
 * reflection; typed text is a `response` unless they name a journal or reflection); a file only or a
 * quiz → never open writing; typed text or a file → open writing (the deliverable check, which runs
 * first, keeps a file the words call for). Otherwise the word rules below, unchanged.
 */
export function detectOpenWritingTask(meta: {
  title: string
  itemType?: string
  pageText?: string
  handIn?: CourseHandIn[]
}): OpenWritingTask {
  const route = handInRoute(meta.handIn)
  if (route) {
    const words = detectWritingByWords(meta)
    if (route === 'file') return { isWriting: false, kind: null, reason: 'the course data says it is handed in as a file' }
    if (route === 'quiz') return { isWriting: false, kind: null, reason: 'the course data says it is a quiz' }
    const typedOnly = !meta.handIn!.includes('post')
    const kind: OpenWritingKind = typedOnly
      ? words.kind && TYPED_KINDS.has(words.kind) ? words.kind : 'response'
      : words.kind && POST_KINDS.has(words.kind) ? words.kind : 'discussion'
    return { isWriting: true, kind, reason: typedOnly ? 'the course data says it is typed on the portal' : 'the course data says it is a post on a discussion' }
  }
  return detectWritingByWords(meta)
}

/** The word rules (no course data): the item's title and type, then the page's vocabulary. */
function detectWritingByWords(meta: { title: string; itemType?: string; pageText?: string }): OpenWritingTask {
  const hay = `${meta.title || ''} ${meta.itemType || ''}`
  if (NOT_WRITING_RE.test(hay) && !/\b(discussion|forum|journal|thread)\b/i.test(hay)) {
    return { isWriting: false, kind: null, reason: 'item names another task type' }
  }
  for (const [kind, re] of META_RE) {
    if (re.test(hay)) return { isWriting: true, kind, reason: `item reads as ${kind} writing` }
  }
  if (meta.pageText && PAGE_WRITING_RE.test(meta.pageText.slice(0, 20_000))) {
    return { isWriting: true, kind: 'discussion', reason: 'page is a discussion/journal space' }
  }
  return { isWriting: false, kind: null, reason: '' }
}

/** Ranks reveal controls: start a new post/thread/entry first, a plain "Reply" last. */
function revealRank(label: string): number {
  const l = label.toLowerCase()
  if (/\b(new|start|create|compose|add)\b.*\b(thread|post|topic|discussion|entry|journal|blog)\b|^compose\b/.test(l)) return 3
  if (/\b(reply|respond)\s+to\s+(?:this\s+|the\s+)?(?:thread|topic|discussion)\b/.test(l)) return 2
  return 1
}

/** The control that opens a writing editor on this page, or null. Pure (uses the persist gate). */
export function findRevealControl(
  elements: Array<Pick<UniversalNavElement, 'id' | 'label' | 'role' | 'href' | 'context'>>
): { id: string; label: string } | null {
  let best: { id: string; label: string } | null = null
  let bestRank = 0
  for (const e of elements) {
    const cls = classifyControl({ label: e.label, role: e.role, href: e.href, context: e.context })
    if (cls.effect !== 'reveal' || !cls.opensEditor) continue
    const rank = revealRank(e.label)
    if (rank > bestRank) {
      best = { id: e.id, label: e.label }
      bestRank = rank
    }
  }
  return best
}

export interface WritingEditor {
  bodyId: string
  subjectId: string | null
  /** The boxes the piece is written into: the subject (when there is one) and the body, nothing else */
  fieldIds: string[]
}

const BODY_LABEL_RE =
  /\b(message|body|post|reply|response|content|description|text|editor|rich\s*text|entry|comment|answer|discussion|your\s+(?:post|reply|response|answer))\b/i
const SUBJECT_LABEL_RE =
  /^\s*(?:subject|title|thread\s+(?:title|subject)|post\s+(?:title|subject)|entry\s+title|topic\s+title|heading|headline)\b/i

/** What the body rule reads of a box: a box to fill and a box that already holds text carry the same facts. */
type ProseBox = Pick<DomFieldDescriptor, 'kind' | 'label' | 'signals'>

const isProse = (f: ProseBox): boolean => f.kind === 'textarea' || f.kind === 'contenteditable'

/**
 * The body among multi-line boxes, by structure: the page's one rich-text editor when there is
 * exactly one; else the largest shown box (several editors: the largest of them). The label decides
 * only between boxes structure cannot tell apart (same size, or sizes not known), then the first.
 */
function chooseBody<T extends ProseBox>(prose: T[]): T {
  const rich = prose.filter((f) => f.signals?.richText)
  if (rich.length === 1) return rich[0]
  const pool = rich.length > 1 ? rich : prose
  const known = pool.map((f) => f.signals?.area).filter((a): a is number => typeof a === 'number' && a > 0)
  const largest = known.length ? Math.max(...known) : null
  const tied = largest === null ? pool : pool.filter((f) => f.signals?.area === largest)
  if (tied.length === 1) return tied[0]
  return tied.find((f) => BODY_LABEL_RE.test(f.label)) ?? tied[0]
}

/**
 * Locates the writing editor among answerable fields (after non-answer controls were removed): the
 * body by structure (`chooseBody`), the subject as before (a one-line box labelled as a title). Pure.
 */
export function findWritingEditor(fields: DomFieldDescriptor[]): WritingEditor | null {
  const prose = fields.filter((f) => isProse(f) && !f.signals?.visuallyHidden)
  if (!prose.length) return null
  const body = chooseBody(prose)
  const subject = fields.find((f) => f.kind === 'text' && SUBJECT_LABEL_RE.test(`${f.label}`)) ?? null
  return { bodyId: body.id, subjectId: subject?.id ?? null, fieldIds: subject ? [subject.id, body.id] : [body.id] }
}

export interface HeldWritingBody {
  /** The page's place to write this piece already holds text */
  held: boolean
  /** It is a rich-text editor: an editor that is open, whatever else the page offers */
  rich: boolean
}

/**
 * Whether the place to write a one-piece task already holds text that was not sent: the body is
 * chosen by the same structural rule among ALL the page's multi-line boxes, the ones to fill and the
 * ones already filled (the app's own text from an earlier run, or the student's). When the body is
 * one that holds text, nothing on the page is a place to write this piece: not that box (its text is
 * never overwritten) and not a smaller box beside it (a comments box). Pure.
 */
export function heldWritingBody(
  task: OpenWritingTask,
  fields: DomFieldDescriptor[] | null | undefined,
  answered: DomAnsweredControl[] | null | undefined
): HeldWritingBody {
  const none = { held: false, rich: false }
  if (!task.isWriting || task.kind === 'short-answer') return none
  const shown = (f: ProseBox): boolean => isProse(f) && !f.signals?.visuallyHidden
  const filled: ProseBox[] = (answered ?? []).filter(shown)
  if (!filled.length) return none
  const body = chooseBody<ProseBox>([...(fields ?? []).filter(shown), ...filled])
  return filled.includes(body) ? { held: true, rich: Boolean(body.signals?.richText) } : none
}

/** Why nothing was typed, for the log and the run record. */
export const WRITING_BODY_HELD_WHY = 'the place to write already holds text that was not sent'

/** The note when the place to write already holds unsent text: it is left exactly as it is. */
export function writingBodyHeldNote(task: OpenWritingTask, hasDraft: boolean): string {
  const noun = writingNoun(task)
  return hasDraft
    ? `The place to write the ${noun} already holds text that was not sent, so it was left as it is. The new draft is in a file: paste it over the old text if you prefer it. Nothing was posted.`
    : `The place to write the ${noun} already holds text that was not sent, so it was left as it is. Nothing was posted.`
}

/**
 * Whether a one-piece writing task's page is ready to be written on: its editor is on the page.
 * Fields that are no place to write a piece (a board's search box, a sort list, a page number) do
 * not make it ready, in any language: the editor is still closed and has to be opened first. Null
 * when the task is not one written piece (the caller's own rule decides). Pure.
 */
export function writingPageReady(task: OpenWritingTask, fields: DomFieldDescriptor[] | null | undefined): boolean | null {
  if (!task.isWriting || task.kind === 'short-answer') return null
  return Boolean(findWritingEditor(fields ?? []))
}

/**
 * Whether a click opened a place to write, judged by its outcome: the page now shows more
 * multi-line boxes than before (field ids are given anew on every read, so boxes are counted). Pure.
 */
export function openedWritingBox(before: DomFieldDescriptor[] | null | undefined, after: DomFieldDescriptor[] | null | undefined): boolean {
  const shown = (fields: DomFieldDescriptor[] | null | undefined): number => (fields ?? []).filter((f) => isProse(f) && !f.signals?.visuallyHidden).length
  return shown(after) > shown(before)
}

/**
 * For a writing task, the only things to fill are the piece's own boxes: never the "post
 * anonymously" / "subscribe" / rating controls that sit in the same form. A one-piece task (a post,
 * an entry, a reflection, a typed response) is written into its subject and its body only: any other
 * free-text box on the page (a submission comments box) is left exactly as it is, and once the body
 * was written (`bodyWritten`) nothing more is. A short-answer set may mix in choice questions and
 * holds several answers, so there the text-like restriction applies only while a writing editor is
 * on the page.
 */
export function restrictToWritingFields<T extends DomFieldDescriptor>(
  task: OpenWritingTask,
  fields: T[],
  opts: { bodyWritten?: boolean; answered?: DomAnsweredControl[] | null } = {}
): T[] {
  if (!task.isWriting) return fields
  const textLike = (f: T): boolean => f.kind === 'text' || f.kind === 'textarea' || f.kind === 'contenteditable'
  if (task.kind === 'short-answer') return findWritingEditor(fields) ? fields.filter(textLike) : fields
  if (opts.bodyWritten) return []
  // The body already holds unsent text: no other box on the page takes the piece in its place
  if (heldWritingBody(task, fields, opts.answered).held) return []
  const editor = findWritingEditor(fields)
  if (!editor) return []
  return fields.filter((f) => editor.fieldIds.includes(f.id))
}

/**
 * The snapshot the writer sees on a one-piece writing task: the markers of the free-text boxes left
 * alone are taken out of the page text, so nothing asks for them. Pure; the same object when nothing
 * changes (and always on a short-answer set, which writes every box).
 */
export function withoutLeftAloneBoxes<T extends DomPageSnapshot>(snap: T, task: OpenWritingTask, written: DomFieldDescriptor[]): T {
  if (!task.isWriting || task.kind === 'short-answer') return snap
  const keep = new Set(written.map((f) => f.id))
  const alone = snap.fields.filter((f) => !keep.has(f.id) && (f.kind === 'text' || isProse(f)))
  if (!alone.length) return snap
  let text = snap.documentText || ''
  for (const f of alone) text = removeFieldMarker(text, f.id)
  return { ...snap, documentText: text }
}

const KIND_NOUN: Record<OpenWritingKind, string> = {
  discussion: 'discussion post',
  reply: 'reply to classmates',
  journal: 'journal entry',
  reflection: 'reflection',
  'short-answer': 'short written answer',
  response: 'written response'
}

export function writingNoun(task: OpenWritingTask): string {
  return task.kind ? KIND_NOUN[task.kind] : 'written response'
}

/**
 * What the task chooser (portal-autopilot.ts `decideUniversalTaskStep`) is asked when no compose or
 * reply control is known on a writing task: the control that opens the place to write this piece.
 * The product's run and the eval capture ask it the same way.
 */
export function openWritingEditorGoal(task: OpenWritingTask): { kind: 'open-writing-editor'; writingNoun: string } {
  return { kind: 'open-writing-editor', writingNoun: writingNoun(task) }
}

/**
 * After the chooser's click: whether it opened a place to write, judged by outcome
 * (`openedWritingBox` against the boxes shown before). A page may draw the box late, so the page is
 * read a few times. The product's run and the eval capture judge the click the same way.
 */
export async function waitForOpenedWritingBox(
  before: DomFieldDescriptor[] | null | undefined,
  ops: { recapture: () => Promise<DomPageSnapshot | null>; wait: (ms: number) => Promise<void>; signal?: AbortSignal },
  opts: { polls?: number; pollMs?: number } = {}
): Promise<boolean> {
  const polls = opts.polls ?? 6
  const pollMs = opts.pollMs ?? 500
  let opened = false
  for (let poll = 0; poll < polls && !opened && !ops.signal?.aborted; poll++) {
    if (poll > 0) await ops.wait(pollMs)
    const now = await ops.recapture().catch(() => null)
    opened = openedWritingBox(before, now?.fields)
  }
  return opened
}

/** Extra solver context for a writing task: what to write and the prompt shown before the reveal. */
export function buildWritingSolverContext(task: OpenWritingTask, promptText?: string): string {
  if (!task.isWriting) return ''
  const noun = writingNoun(task)
  const lines = [
    `This task is open writing: a ${noun}. Write the complete ${noun} the prompt asks for, as the student, in first person.`,
    'Answer every part of the question; meet any stated length, word count or number of points; use specific examples and the course material in the reference context where it is relevant (name the reading/lecture you draw on).',
    'Plain text only: paragraphs separated by a blank line, no markdown, no headings unless the prompt asks. Never write placeholders or notes to the student.',
    'Write like a real student — jump straight into the claim or reading (NEVER open with "In today’s world", "Throughout history", or "It is important to note"). Avoid AI crutches ("delve", "tapestry", "multifaceted", "pivotal role", "serves as a testament") and vary sentence lengths naturally.',
    'A subject/title box gets a short, specific, natural title (4–8 words, NO "Topic: Long Subtitle" colons). Leave options, ratings and checkboxes alone.',
    'The page may also show classmates\' posts. Never copy, paraphrase or borrow their wording, examples or ideas — the post is the student\'s own work (a reply may respond to the one post it answers).'
  ]
  // Field markers may hold placeholders containing "]" (seen on a real template page): match up to "]]".
  const prompt = String(promptText || '').replace(/\[\[(?:INPUT|TEXTAREA|SELECT|CHECKBOX|RADIO|FIGURE)\b[\s\S]*?\]\]/g, ' ').replace(/\s+\n/g, '\n').trim()
  if (prompt) lines.push(`Writing prompt as shown on the topic page:\n${prompt.slice(0, 6000)}`)
  return lines.join('\n')
}

export const DRAFT_SUBJECT_ID = 'af_draft_subject'
export const DRAFT_BODY_ID = 'af_draft_body'

/**
 * A snapshot with one virtual subject box and one virtual body box, so the existing solver can draft
 * the post even when the page offers no editor. Pure.
 */
export function buildDraftOnlySnapshot<T extends DomPageSnapshot>(snap: T, task: OpenWritingTask): T {
  const noun = writingNoun(task)
  return {
    ...snap,
    documentText: `${snap.documentText || ''}\n\nSubject: [[INPUT id="${DRAFT_SUBJECT_ID}" type="text"]]\nYour ${noun}: [[TEXTAREA id="${DRAFT_BODY_ID}"]]`,
    fields: [
      { id: DRAFT_SUBJECT_ID, kind: 'text', label: `Subject / title of the ${noun}` },
      { id: DRAFT_BODY_ID, kind: 'textarea', label: `Your ${noun}` }
    ],
    stepSubmitGroups: []
  }
}

export function safeName(name: string): string {
  const c = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (c.length <= 72) return c || 'Written response'
  const head = c.slice(0, 72)
  const cut = head.lastIndexOf(' ')
  return (cut >= 36 ? head.slice(0, cut) : head).replace(/[\s,;:(–—-]+$/, '')
}

/** Saves the drafted post as a plain-text file the student can paste from. */
export function saveWritingDraft(params: {
  course: string
  title: string
  subject: string
  body: string
  task: OpenWritingTask
  baseDir?: string
}): PortalDeliverableSummary {
  const folderPath = join(
    params.baseDir || deliverablesRoot(),
    safeName(`${params.course ? `${params.course} - ` : ''}${params.title}`)
  )
  mkdirSync(folderPath, { recursive: true })
  const noun = writingNoun(params.task)
  const path = join(folderPath, `${safeName(params.title)} - Draft ${noun}.txt`)
  const text = `${params.subject ? `Subject: ${params.subject.trim()}\n\n` : ''}${params.body.trim()}\n`
  writeFileSync(path, text, 'utf8')
  return {
    kind: 'paper',
    folderPath,
    // The shared file kinds have no plain-text entry; 'docx' renders as a plain "Open" button.
    files: [{ label: `Draft ${noun} (.txt)`, path, kind: 'docx' }],
    humanSteps: [
      `Open the ${noun} page and click its compose/reply button.`,
      'Paste the draft, review it, and post it yourself.'
    ]
  }
}

/** Status lines the student sees. */
export function writingFilledNote(task: OpenWritingTask, filled: number, leftOpenInTab: boolean): string {
  const noun = writingNoun(task)
  return `Drafted your ${noun} in the editor (${filled} box${filled === 1 ? '' : 'es'}) — nothing was posted. Review it${
    leftOpenInTab ? ' in its tab' : ''
  } and post it yourself.`
}

export function writingNoEditorNote(task: OpenWritingTask, why: string, hasDraft: boolean): string {
  const noun = writingNoun(task)
  return hasDraft
    ? `Couldn't find where to write the ${noun} (${why}) — open it and paste the draft. Nothing was posted.`
    : `Couldn't find where to write the ${noun} (${why}) and couldn't draft it — nothing was posted.`
}

/**
 * The note when the place to write sits behind a dialog the page opened over itself (a portal
 * editor asking whether to restore auto-saved text): the student answers it, the app never does.
 */
export function writingBehindDialogNote(task: OpenWritingTask, dialogLabel: string, hasDraft: boolean): string {
  const noun = writingNoun(task)
  const named = dialogLabel ? ` (“${dialogLabel}”)` : ''
  return hasDraft
    ? `The page is asking a question${named} before it shows where to write the ${noun}. Answer it in the tab, then run this task again or paste the draft. Nothing was posted.`
    : `The page is asking a question${named} before it shows where to write the ${noun}. Answer it in the tab, then run this task again. Nothing was posted.`
}

export interface RevealOps {
  captureActionMap: () => Promise<UniversalActionMap | null>
  /** Clicks a tagged action-map element (and follows navigation/new tabs) */
  click: (elementId: string) => Promise<{ ok: boolean }>
  /** Re-reads the page (non-answer controls already removed) */
  recapture: () => Promise<DomPageSnapshot | null>
  wait: (ms: number) => Promise<void>
  /**
   * Puts the page on screen before the editor is opened. Some editors only render in a visible tab
   * (live 2026-12-10: a new-thread editor stayed on "Loading ..." in a background tab, and showing the
   * page afterwards did not resume it). No-op when the page is already visible.
   */
  ensureVisible?: () => Promise<'visible' | 'hidden' | 'unknown'>
  signal?: AbortSignal
}

export interface RevealResult {
  outcome: 'revealed' | 'no-reveal-control' | 'click-failed' | 'editor-not-found'
  control?: { id: string; label: string }
  snapshot?: DomPageSnapshot
  editor?: WritingEditor
  reason: string
}

/**
 * Finds the compose/new-thread/reply control, clicks it (a reveal persists nothing), and polls the
 * page until an editor appears (editors often load asynchronously, inside shadow roots/iframes).
 */
export async function revealWritingEditor(
  ops: RevealOps,
  opts: { polls?: number; pollMs?: number } = {}
): Promise<RevealResult> {
  const map = await ops.captureActionMap()
  if (!map) return { outcome: 'no-reveal-control', reason: 'page controls unreadable' }
  const control = findRevealControl(map.elements)
  if (!control) return { outcome: 'no-reveal-control', reason: 'no compose/new-post/reply button on the page' }
  const shown = ops.ensureVisible ? await ops.ensureVisible() : 'unknown'
  const clk = await ops.click(control.id)
  if (!clk.ok) return { outcome: 'click-failed', control, reason: `"${control.label}" could not be clicked` }
  const polls = opts.polls ?? 8
  const pollMs = opts.pollMs ?? 900
  let last: DomPageSnapshot | null = null
  for (let i = 0; i < polls && !ops.signal?.aborted; i++) {
    await ops.wait(i === 0 ? Math.min(400, pollMs) : pollMs)
    last = await ops.recapture()
    const editor = last ? findWritingEditor(last.fields) : null
    if (last && editor) {
      const via = shown === 'visible' && ops.ensureVisible ? ' (page on screen)' : ''
      return { outcome: 'revealed', control, snapshot: last, editor, reason: `opened the editor via "${control.label}"${via}` }
    }
  }
  return {
    outcome: 'editor-not-found',
    control,
    snapshot: last ?? undefined,
    reason: `clicked "${control.label}" but no text editor appeared`
  }
}
