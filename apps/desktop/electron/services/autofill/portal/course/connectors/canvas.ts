/**
 * Read-only course connector for Canvas LMS (R2, portal/course/course-source.ts; roadmap A5).
 *
 * The one place Canvas-specific knowledge lives (owner-approved: a small read-only connector per
 * major portal behind one universal interface). It reads the course through Canvas's documented REST
 * API (canvas.instructure.com/doc/api), reached with the student's signed-in tab (`PortalFetch`, GET
 * only). `{c}` is the course id from the address `/courses/{c}`; every list is paged with
 * `per_page=100&page=N` (the `Link` header cannot be read through `PortalFetch`):
 *
 *   GET /api/v1/courses/{c}?include[]=syllabus_body                        → is this Canvas? + syllabus (Courses)
 *   GET /api/v1/courses/{c}/modules?include[]=items&include[]=content_details → modules and their items (Modules)
 *   GET /api/v1/courses/{c}/modules/{m}/items?include[]=content_details    → items of a module too large to inline
 *   GET /api/v1/courses/{c}/assignments                                    → descriptions, rubrics, due dates (Assignments)
 *   GET /api/v1/courses/{c}/discussion_topics                              → prompts (Discussion Topics; no announcements)
 *   GET /api/v1/courses/{c}/quizzes                                        → classic quizzes (Quizzes; never an attempt)
 *   GET /api/v1/courses/{c}/pages                                          → pages outside modules (Pages; no bodies)
 *   GET /api/v1/courses/{c}/files                                          → file names and types (Files)
 *   readItem:
 *   GET /api/v1/courses/{c}/pages/{page url}                               → one page's body
 *   GET /api/v1/courses/{c}?include[]=syllabus_body                        → the syllabus body
 *   GET /courses/{c}/files/{f}/download?download_frd=1&preview=1           → one file's bytes
 *   listDue:
 *   GET /api/v1/courses/{c}/assignments?include[]=submission&include[]=submission_comments → the student's own state of each (handed in, excused, locked) and the instructor's comments on it
 *
 * Read-only, also for module progress: `preview=1` makes Canvas serve a file without recording it as
 * viewed (files_controller `send_stored_file`: no `context_module_action(:read)` when `preview` is
 * set). Never requested: a module item's own address or its `url` (the API's module_item_redirect
 * marks the item read), `.../done`, `.../mark_read`, `.../read`, `.../read_all`, a quiz's
 * `preview_url` or any quiz submission address. Nothing else is ever requested. No school's host or
 * course appears here.
 */
import type {
  CourseDueItem,
  CourseHandIn,
  CourseItemContent,
  CourseLink,
  CourseNode,
  CourseNodeKind,
  CourseSource,
  CourseSourceContext,
  CourseTree,
  PortalFetchResult
} from '../course-source'
import { redactUrlForTrace } from '../../../flight-recorder'
import { dueItemsFromTree } from '../course-due-list'
import { handInList, normalizeFileTypes } from '../hand-in'
import { extractHtmlLinks, htmlToPlainText, isMediaFileName, parsePortalJson } from './d2l'

export const CANVAS_SOURCE_ID = 'canvas'
/** Canvas's own cap on `per_page` (lib/api.rb MAX_PER_PAGE). A shorter page is the last one. */
export const CANVAS_PAGE_SIZE = 100
/** Most pages read of one list (10,000 entries): a course larger than that is logged, not cut silently. */
export const CANVAS_MAX_PAGES = 100

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Raw shapes (only the fields read; everything optional — the portal's JSON is not trusted)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CanvasCourse {
  id?: number | string
  name?: string
  syllabus_body?: string | null
}

export interface CanvasContentDetails {
  due_at?: string | null
  unlock_at?: string | null
  lock_at?: string | null
  locked_for_user?: boolean
}

export interface CanvasModuleItem {
  id?: number | string
  module_id?: number | string
  position?: number
  title?: string
  indent?: number
  /** File, Page, Discussion, Assignment, Quiz, SubHeader, ExternalUrl, ExternalTool. */
  type?: string
  content_id?: number | string
  html_url?: string
  url?: string
  page_url?: string
  external_url?: string
  published?: boolean
  content_details?: CanvasContentDetails | null
}

export interface CanvasModule {
  id?: number | string
  position?: number
  name?: string
  unlock_at?: string | null
  state?: string
  published?: boolean
  items_count?: number
  items?: CanvasModuleItem[] | null
}

export interface CanvasRubricRating {
  description?: string | null
  long_description?: string | null
  points?: number | null
}

export interface CanvasRubricCriterion {
  description?: string | null
  long_description?: string | null
  points?: number | null
  ratings?: CanvasRubricRating[] | null
}

/** The student's own hand-in of an assignment, as the Assignments list gives it with `include[]=submission`. */
export interface CanvasSubmission {
  workflow_state?: string | null
  submitted_at?: string | null
  excused?: boolean | null
  missing?: boolean | null
  /** Points the instructor gave, once graded. */
  score?: number | null
  graded_at?: string | null
  /** The student's own id, to tell the instructor's comments from the student's (present with the comments). */
  user_id?: number | string | null
  /** Present only when asked for (`include[]=submission_comments`). */
  submission_comments?: CanvasSubmissionComment[] | null
}

/** A comment on a hand-in: the instructor's feedback, or the student's own reply. */
export interface CanvasSubmissionComment {
  author_id?: number | string | null
  comment?: string | null
  created_at?: string | null
}

export interface CanvasAssignment {
  id?: number | string
  name?: string
  description?: string | null
  due_at?: string | null
  /** The last moment Canvas takes a hand-in; null when there is none. */
  lock_at?: string | null
  /** Before this the assignment is not yet open to students. */
  unlock_at?: string | null
  html_url?: string
  published?: boolean
  locked_for_user?: boolean
  /** The most the assignment is worth, in points. */
  points_possible?: number | null
  /** Present only when asked for (`include[]=submission`): the signed-in student's own. */
  submission?: CanvasSubmission | null
  /**
   * How the student hands it in (Assignments API): online_text_entry, online_upload, online_url,
   * media_recording, student_annotation, discussion_topic, online_quiz, external_tool, on_paper, none.
   */
  submission_types?: string[] | null
  /** For online_upload: the file extensions it takes, when the instructor limited them. */
  allowed_extensions?: string[] | null
  quiz_id?: number | string | null
  is_quiz_lti_assignment?: boolean
  discussion_topic?: { id?: number | string } | null
  rubric?: CanvasRubricCriterion[] | null
  rubric_settings?: { title?: string | null } | null
}

export interface CanvasAttachment {
  id?: number | string
  display_name?: string
  filename?: string
  'content-type'?: string
  locked_for_user?: boolean
}

export interface CanvasDiscussionTopic {
  id?: number | string
  title?: string
  message?: string | null
  html_url?: string
  assignment_id?: number | string | null
  published?: boolean
  locked_for_user?: boolean
  attachments?: CanvasAttachment[] | null
}

export interface CanvasQuiz {
  id?: number | string
  title?: string
  description?: string | null
  html_url?: string
  due_at?: string | null
  published?: boolean
  locked_for_user?: boolean
}

export interface CanvasPage {
  page_id?: number | string
  url?: string
  title?: string
  published?: boolean
  front_page?: boolean
  locked_for_user?: boolean
}

export interface CanvasFile {
  id?: number | string
  display_name?: string
  filename?: string
  'content-type'?: string
  mime_class?: string
  locked?: boolean
  locked_for_user?: boolean
}

/** Everything the portal answered, ready to be turned into a tree (pure step, tested offline). */
export interface CanvasCourseData {
  origin: string
  courseId: string
  course: CanvasCourse
  modules: CanvasModule[]
  assignments: CanvasAssignment[]
  topics: CanvasDiscussionTopic[]
  quizzes: CanvasQuiz[]
  pages: CanvasPage[]
  files: CanvasFile[]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Addresses
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The course's origin and id from any address inside it: the path starts `/courses/{digits}`
 * (`/courses/12`, `/courses/12/modules`, `/courses/12/assignments/5`). null otherwise — a D2L address
 * (`/d2l/…`) never has this shape. Other sites use the same shape too: `listCourse` decides.
 */
export function canvasCourseFromUrl(courseUrl: string): { origin: string; courseId: string } | null {
  let u: URL
  try {
    u = new URL(courseUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const m = /^\/courses\/(\d+)(?:\/|$)/.exec(u.pathname)
  return m ? { origin: u.origin, courseId: m[1] } : null
}

const apiBase = (origin: string, courseId: string): string => `${origin}/api/v1/courses/${courseId}`
const coursePage = (origin: string, courseId: string, rest: string): string => `${origin}/courses/${courseId}/${rest}`

export function canvasCourseInfoUrl(origin: string, courseId: string): string {
  return `${apiBase(origin, courseId)}?include[]=syllabus_body`
}

/** A file's bytes, served without counting as a view for module progress (`preview=1`). */
export function canvasFileContentUrl(origin: string, courseId: string, fileId: string): string {
  return `${coursePage(origin, courseId, `files/${fileId}/download`)}?download_frd=1&preview=1`
}

export function canvasPageApiUrl(origin: string, courseId: string, pageUrl: string): string {
  return `${apiBase(origin, courseId)}/pages/${encodeURIComponent(pageUrl)}`
}

function pagedUrl(base: string, page: number): string {
  return `${base}${base.includes('?') ? '&' : '?'}per_page=${CANVAS_PAGE_SIZE}&page=${page}`
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Building the tree (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
}

function idOf(v: unknown): string {
  const s = str(v)
  return /^\d+$/.test(s) ? s : ''
}

function isoDate(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

function html(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** An outside address as given (http/https only), or ''. */
function webAddress(raw: unknown, origin: string): string {
  const s = str(raw)
  if (!s) return ''
  try {
    const u = new URL(s, `${origin}/`)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : ''
  } catch {
    return ''
  }
}

/** A page slug as it may appear inside a node id and an address. */
function pageSlug(v: unknown): string {
  const s = str(v)
  return s && !/[\s/?#]/.test(s) ? s : ''
}

function hasExtension(name: string): boolean {
  return /\.[a-z0-9]{1,8}$/i.test(name.trim())
}

/** A rubric as text, in the same shape the D2L connector gives one. */
export function canvasRubricToText(a: CanvasAssignment): string {
  const criteria = Array.isArray(a.rubric) ? a.rubric : []
  if (!criteria.length) return ''
  const lines: string[] = []
  const title = str(a.rubric_settings?.title)
  lines.push(title ? `Rubric: ${title}` : 'Rubric')
  for (const c of criteria) {
    const name = str(c?.description)
    if (!name) continue
    const long = str(c.long_description)
    const pts = typeof c.points === 'number' ? ` (${c.points} pts)` : ''
    lines.push(`- ${name}${pts}${long ? `: ${long}` : ''}`)
    for (const r of Array.isArray(c.ratings) ? c.ratings : []) {
      const level = str(r?.description)
      const rpts = typeof r?.points === 'number' ? `${r.points} pts` : ''
      const text = str(r?.long_description)
      const head = [level, rpts].filter(Boolean).join(', ')
      if (head || text) lines.push(`  ${head ? `${head}: ` : ''}${text}`.trimEnd())
    }
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

type Draft = Omit<CourseNode, 'order' | 'parentId'> & { children: Draft[]; sort: number; seq: number }

function draft(node: Omit<CourseNode, 'order' | 'parentId'>, sort = 0, seq = 0): Draft {
  return { ...node, children: [], sort, seq }
}

function withText(d: Draft, description: string, links: CourseLink[]): Draft {
  if (description) d.description = description
  if (links.length) d.descriptionLinks = links
  return d
}

function sortDrafts(list: Draft[]): void {
  list.sort((a, b) => a.sort - b.sort || a.seq - b.seq)
}

/**
 * Canvas's submission types as the closed hand-in list (facts only). Types with no place in it
 * (a web address, a media recording, an annotation) are left out; nothing known → undefined.
 */
const CANVAS_HAND_IN: Record<string, CourseHandIn> = {
  online_text_entry: 'text',
  online_upload: 'file',
  discussion_topic: 'post',
  online_quiz: 'quiz',
  external_tool: 'tool',
  on_paper: 'none',
  none: 'none'
}

export function canvasHandIn(a: Pick<CanvasAssignment, 'submission_types' | 'allowed_extensions'> | null | undefined): { handIn?: CourseHandIn[]; handInFileTypes?: string[] } {
  const types = Array.isArray(a?.submission_types) ? a!.submission_types! : []
  const handIn = handInList(types.map((t) => (typeof t === 'string' ? CANVAS_HAND_IN[t.trim()] : undefined)))
  const fileTypes = handIn?.includes('file') ? normalizeFileTypes(a?.allowed_extensions) : undefined
  return { ...(handIn ? { handIn } : {}), ...(fileTypes ? { handInFileTypes: fileTypes } : {}) }
}

/** Kind and node id of an assignment record: a quiz or a graded discussion is that, not an assignment. */
function assignmentIdentity(a: CanvasAssignment, topicOfAssignment: Map<string, string>): { kind: 'assignment' | 'discussion' | 'quiz'; id: string } | null {
  const aid = idOf(a?.id)
  if (!aid) return null
  const quizId = idOf(a.quiz_id)
  if (quizId) return { kind: 'quiz', id: `quiz:${quizId}` }
  const types = Array.isArray(a.submission_types) ? a.submission_types : []
  const topicId = idOf(a.discussion_topic?.id) || topicOfAssignment.get(aid) || ''
  if (topicId) return { kind: 'discussion', id: `discussion:${topicId}` }
  if (types.includes('discussion_topic')) return { kind: 'discussion', id: `discussion:assignment-${aid}` }
  if (a.is_quiz_lti_assignment === true) return { kind: 'quiz', id: `quiz:assignment-${aid}` }
  return { kind: 'assignment', id: `assignment:${aid}` }
}

/**
 * Turns what the portal answered into a course tree. Pure: no requests; `readAt` is the only clock
 * (a module whose `unlock_at` is after it is not yet released).
 */
export function buildCanvasCourseTree(data: CanvasCourseData, course: { name: string; courseUrl: string }, readAt = Date.now()): CourseTree {
  const { origin, courseId } = data
  const page = (rest: string): string => coursePage(origin, courseId, rest)

  // ── Index the lists by their node id
  const topicOfAssignment = new Map<string, string>()
  const topics = new Map<string, CanvasDiscussionTopic>()
  for (const t of data.topics) {
    const id = idOf(t?.id)
    if (!id || topics.has(id)) continue
    topics.set(id, t)
    const aid = idOf(t.assignment_id)
    if (aid) topicOfAssignment.set(aid, id)
  }
  const quizzes = new Map<string, CanvasQuiz>()
  for (const q of data.quizzes) {
    const id = idOf(q?.id)
    if (id && !quizzes.has(id)) quizzes.set(id, q)
  }
  /** Assignment records by node id (`assignment:5`, `quiz:7`, `discussion:9`) and by assignment id. */
  const records = new Map<string, CanvasAssignment>()
  const recordIdOfAssignment = new Map<string, string>()
  for (const a of data.assignments) {
    const who = assignmentIdentity(a, topicOfAssignment)
    if (!who || records.has(who.id)) continue
    records.set(who.id, a)
    recordIdOfAssignment.set(idOf(a.id), who.id)
  }
  const files = new Map<string, CanvasFile>()
  for (const f of data.files) {
    const id = idOf(f?.id)
    if (id && !files.has(id)) files.set(id, f)
  }
  const pages = new Map<string, CanvasPage>()
  for (const p of data.pages) {
    const slug = pageSlug(p?.url)
    if (slug && !pages.has(slug)) pages.set(slug, p)
  }

  // ── One node per kind of thing, from whatever is known of it
  const fileDraft = (fileId: string, title: string, extraAlt: string[], meta: { hidden?: boolean }): Draft => {
    const f = files.get(fileId)
    const display = str(f?.display_name)
    let fileName = hasExtension(display) ? display : ''
    if (!fileName) {
      const stored = str(f?.filename)
      try {
        fileName = hasExtension(stored) ? decodeURIComponent(stored.replace(/\+/g, ' ')) : ''
      } catch {
        fileName = stored
      }
    }
    if (!fileName && hasExtension(title)) fileName = title
    const type = str(f?.['content-type']).toLowerCase()
    const media = type ? /^(video|audio|image)\//.test(type) : isMediaFileName(fileName || title)
    const d = draft({
      id: `file:${fileId}`,
      kind: 'file',
      title: title || display || fileName || 'Untitled',
      url: page(`files/${fileId}`),
      altUrls: [...extraAlt, page(`files/${fileId}/download`), page(`files/${fileId}/preview`)],
      ...(fileName ? { fileName } : {}),
      readable: !media
    })
    if (meta.hidden || f?.locked === true || f?.locked_for_user === true) d.hidden = true
    return d
  }

  const pageDraft = (slug: string, title: string, extraAlt: string[], meta: { hidden?: boolean }): Draft => {
    const p = pages.get(slug)
    const d = draft({
      id: `file:page-${slug}`,
      kind: 'file',
      title: title || str(p?.title) || slug,
      url: page(`pages/${slug}`),
      ...(extraAlt.length ? { altUrls: extraAlt } : {}),
      // Read as an HTML document through the pages API (readItem)
      readable: true
    })
    if (meta.hidden || p?.published === false || p?.locked_for_user === true) d.hidden = true
    return d
  }

  const attachmentDrafts = (list: CanvasAttachment[] | null | undefined): Draft[] => {
    const out: Draft[] = []
    for (const att of Array.isArray(list) ? list : []) {
      const fid = idOf(att?.id)
      if (!fid) continue
      const d = fileDraft(fid, str(att.display_name) || str(att.filename), [], { hidden: att.locked_for_user === true })
      if (!d.fileName && hasExtension(str(att.display_name))) d.fileName = str(att.display_name)
      d.seq = out.length
      out.push(d)
    }
    return out
  }

  /** An assignment / graded discussion / quiz node by its node id, from the lists. */
  const activityDraft = (
    nodeId: string,
    kind: 'assignment' | 'discussion' | 'quiz',
    title: string,
    extraAlt: string[],
    details: CanvasContentDetails | null | undefined,
    meta: { hidden?: boolean }
  ): Draft => {
    const portalId = nodeId.slice(nodeId.indexOf(':') + 1)
    const rec = records.get(nodeId)
    const topic = kind === 'discussion' ? topics.get(portalId) : undefined
    const quiz = kind === 'quiz' ? quizzes.get(portalId) : undefined
    const recUrl = idOf(rec?.id) ? page(`assignments/${idOf(rec?.id)}`) : ''
    const ownUrl =
      kind === 'discussion' && idOf(portalId)
        ? page(`discussion_topics/${portalId}`)
        : kind === 'quiz' && idOf(portalId)
          ? page(`quizzes/${portalId}`)
          : kind === 'assignment' && idOf(portalId)
            ? page(`assignments/${portalId}`)
            : recUrl
    const altUrls = [...extraAlt, ...(recUrl && recUrl !== ownUrl ? [recUrl] : [])]
    const d = draft({
      id: nodeId,
      kind,
      title: title || str(topic?.title) || str(quiz?.title) || str(rec?.name) || 'Untitled',
      ...(ownUrl ? { url: ownUrl } : {}),
      ...(altUrls.length ? { altUrls } : {}),
      readable: false
    })
    // The prompt: the topic's message, the quiz's description, else the assignment's description
    const bodyHtml = html(topic?.message) || html(quiz?.description) || html(rec?.description)
    const parts = [htmlToPlainText(bodyHtml)]
    if (rec) parts.push(canvasRubricToText(rec))
    withText(d, parts.filter(Boolean).join('\n\n'), extractHtmlLinks(bodyHtml, origin))
    const due = isoDate(rec?.due_at) || isoDate(quiz?.due_at) || isoDate(details?.due_at)
    if (due) d.dueAt = due
    // How it is handed in, from the assignment record (a discussion or quiz without one: by its kind)
    const how = canvasHandIn(rec)
    if (how.handIn) d.handIn = how.handIn
    if (how.handInFileTypes) d.handInFileTypes = how.handInFileTypes
    const record = [rec, topic, quiz].filter(Boolean) as Array<{ published?: boolean; locked_for_user?: boolean }>
    if (meta.hidden || details?.locked_for_user === true || record.some((r) => r.published === false || r.locked_for_user === true)) d.hidden = true
    if (topic) d.children.push(...attachmentDrafts(topic.attachments))
    return d
  }

  const linked = new Set<string>()

  const itemDraft = (it: CanvasModuleItem, seq: number, moduleHidden: boolean): Draft | null => {
    const itemId = idOf(it?.id)
    if (!itemId) return null
    const type = str(it.type)
    const title = str(it.title)
    // The address the module list opens for this item (Canvas UI). Kept for matching only: it is
    // never requested, since opening it can count the item as viewed.
    const itemUrl = page(`modules/items/${itemId}`)
    const hidden = moduleHidden || it.published === false || it.content_details?.locked_for_user === true
    const contentId = idOf(it.content_id)
    let d: Draft | null = null
    switch (type) {
      case 'File':
        if (contentId) d = fileDraft(contentId, title, [itemUrl], { hidden })
        break
      case 'Page': {
        const slug = pageSlug(it.page_url)
        if (slug) d = pageDraft(slug, title, [itemUrl], { hidden })
        break
      }
      case 'Assignment': {
        if (!contentId) break
        const recId = recordIdOfAssignment.get(contentId) ?? `assignment:${contentId}`
        const kind = recId.slice(0, recId.indexOf(':')) as 'assignment' | 'discussion' | 'quiz'
        d = activityDraft(recId, kind, title, [itemUrl], it.content_details, { hidden })
        break
      }
      case 'Discussion':
        if (contentId) d = activityDraft(`discussion:${contentId}`, 'discussion', title, [itemUrl], it.content_details, { hidden })
        break
      case 'Quiz':
        if (contentId) d = activityDraft(`quiz:${contentId}`, 'quiz', title, [itemUrl], it.content_details, { hidden })
        break
      case 'ExternalUrl': {
        const ext = webAddress(it.external_url, origin)
        d = ext
          ? draft({ id: `link:${itemId}`, kind: 'link', title: title || ext, url: ext, altUrls: [itemUrl], readable: false })
          : draft({ id: `other:${itemId}`, kind: 'other', title: title || 'Untitled', url: itemUrl, readable: false })
        break
      }
      case 'ExternalTool': {
        const ext = webAddress(it.external_url, origin)
        d = draft({ id: `tool:${itemId}`, kind: 'tool', title: title || 'Untitled', url: itemUrl, ...(ext ? { altUrls: [ext] } : {}), readable: false })
        break
      }
      case 'SubHeader':
        // A heading line inside a module: no content, no address
        d = draft({ id: `other:${itemId}`, kind: 'other', title: title || 'Untitled', readable: false })
        break
      default:
        break
    }
    if (!d) d = draft({ id: `other:${itemId}`, kind: 'other', title: title || 'Untitled', url: itemUrl, readable: false })
    if (linked.has(d.id)) return null // the same content in two places: keep the first
    linked.add(d.id)
    if (hidden) d.hidden = true
    d.sort = typeof it.position === 'number' ? it.position : 0
    d.seq = seq
    return d
  }

  // ── Modules in portal order
  const roots: Draft[] = []
  let seq = 0
  for (const m of data.modules) {
    const moduleId = idOf(m?.id)
    if (!moduleId) continue
    const unlock = isoDate(m.unlock_at)
    const hidden = m.published === false || (unlock !== undefined && Date.parse(unlock) > readAt)
    const d = draft(
      { id: `module:${moduleId}`, kind: 'module', title: str(m.name) || 'Untitled', url: page(`modules/${moduleId}`), readable: false },
      typeof m.position === 'number' ? m.position : 0,
      seq++
    )
    if (hidden) d.hidden = true
    let n = 0
    for (const it of Array.isArray(m.items) ? m.items : []) {
      const c = itemDraft(it, n++, hidden)
      if (c) d.children.push(c)
    }
    sortDrafts(d.children)
    roots.push(d)
  }
  sortDrafts(roots)

  // ── The syllabus, when the course has one
  const syllabus: Draft[] = []
  const syllabusText = htmlToPlainText(html(data.course.syllabus_body))
  if (syllabusText) {
    syllabus.push(draft({ id: 'file:syllabus', kind: 'file', title: 'Syllabus', url: page('assignments/syllabus'), readable: true }))
  }

  // ── What the modules do not place, in groups after the real modules
  const groups: Draft[] = []
  const group = (id: string, title: string, children: Draft[]): void => {
    if (!children.length) return
    const g = draft({ id, kind: 'module', title, readable: false })
    g.children = children
    groups.push(g)
  }
  const unplaced = <T>(list: Iterable<[string, T]>, make: (id: string, v: T) => Draft | null): Draft[] => {
    const out: Draft[] = []
    for (const [id, v] of list) {
      if (linked.has(id)) continue
      const d = make(id, v)
      if (!d) continue
      linked.add(d.id)
      d.seq = out.length
      out.push(d)
    }
    return out
  }
  const assignmentsByNodeId = [...records].filter(([id]) => id.startsWith('assignment:'))
  group('module:assignments', 'Assignments', unplaced(assignmentsByNodeId, (id, a) => activityDraft(id, 'assignment', str(a.name), [], null, {})))
  const discussionIds: Array<[string, string]> = [
    ...[...topics.entries()].map(([tid, t]): [string, string] => [`discussion:${tid}`, str(t.title)]),
    ...[...records].filter(([id]) => id.startsWith('discussion:assignment-')).map(([id, a]): [string, string] => [id, str(a.name)])
  ]
  group('module:discussions', 'Discussions', unplaced(discussionIds, (id, title) => activityDraft(id, 'discussion', title, [], null, {})))
  const quizIds: Array<[string, string]> = [
    ...[...quizzes.entries()].map(([qid, q]): [string, string] => [`quiz:${qid}`, str(q.title)]),
    ...[...records].filter(([id]) => id.startsWith('quiz:') && !quizzes.has(id.slice(5))).map(([id, a]): [string, string] => [id, str(a.name)])
  ]
  group('module:quizzes', 'Quizzes', unplaced(quizIds, (id, title) => activityDraft(id, 'quiz', title, [], null, {})))
  group(
    'module:pages',
    'Pages',
    unplaced([...pages.entries()].map(([slug, p]): [string, CanvasPage] => [`file:page-${slug}`, p]), (id, p) => pageDraft(id.slice('file:page-'.length), str(p.title), [], {}))
  )
  // Files already placed under a discussion are not listed twice
  const attached = new Set<string>()
  const collect = (list: Draft[]): void => {
    for (const d of list) {
      attached.add(d.id)
      collect(d.children)
    }
  }
  collect([...roots, ...groups])
  group(
    'module:files',
    'Files',
    unplaced(
      [...files.entries()].filter(([fid]) => !attached.has(`file:${fid}`)).map(([fid, f]): [string, CanvasFile] => [`file:${fid}`, f]),
      (id, f) => fileDraft(id.slice('file:'.length), str(f.display_name) || str(f.filename), [], {})
    )
  )

  // ── Parents before children, siblings in order; an id seen twice keeps its first node
  const nodes: CourseNode[] = []
  const usedIds = new Set<string>()
  const emit = (list: Draft[], parentId: string | null, parentHidden: boolean): void => {
    let order = 0
    for (const d of list) {
      if (usedIds.has(d.id)) continue
      usedIds.add(d.id)
      const { children, sort: _sort, seq: _seq, ...node } = d
      void _sort
      void _seq
      const hidden = Boolean(node.hidden) || parentHidden
      nodes.push({ ...node, ...(hidden ? { hidden: true } : {}), parentId, order: order++ })
      emit(children, d.id, hidden)
    }
  }
  emit([...syllabus, ...roots, ...groups], null, false)

  return { version: 1, sourceId: CANVAS_SOURCE_ID, courseName: course.name, courseUrl: course.courseUrl, readAt, nodes }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading the portal
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface Reader {
  get: (url: string) => Promise<{ res: PortalFetchResult; json: unknown }>
  log: (level: 'info' | 'warn', msg: string) => void
}

function makeReader(ctx: CourseSourceContext): Reader {
  const log = (level: 'info' | 'warn', msg: string): void => {
    try {
      ctx.onLog?.(level, `canvas: ${msg}`)
    } catch {
      /* a logger must never break the read */
    }
  }
  return {
    log,
    get: async (url) => {
      if (ctx.signal.aborted) throw new Error('aborted')
      let res: PortalFetchResult
      try {
        res = await ctx.fetch.get(url, ctx.signal)
      } catch (e) {
        res = { ok: false, status: 0, mime: '', bytes: null, error: e instanceof Error ? e.message : String(e) }
      }
      if (ctx.signal.aborted) throw new Error('aborted')
      return { res, json: parsePortalJson(res) }
    }
  }
}

/**
 * One list, every page of it: `per_page=100&page=N` until a page is shorter than 100. A first page
 * that is not a list (tool turned off for students, 401/403/404) is an empty list, logged once. A
 * later page that fails, repeats earlier entries, or the page cap ends the read with a warning: the
 * list may be incomplete and the log says so.
 */
async function readPaged<T>(base: string, what: string, r: Reader): Promise<T[]> {
  const out: T[] = []
  const seen = new Set<string>()
  for (let n = 1; n <= CANVAS_MAX_PAGES; n++) {
    const url = pagedUrl(base, n)
    const { res, json } = await r.get(url)
    if (!Array.isArray(json)) {
      if (n === 1) r.log('warn', `${what} not available (status ${res.status}) — ${redactUrlForTrace(url)}`)
      else r.log('warn', `${what}: page ${n} not readable (status ${res.status}); ${out.length} entries read, the list may be incomplete`)
      return out
    }
    let fresh = 0
    for (const e of json as T[]) {
      const key = e && typeof e === 'object' ? str((e as Record<string, unknown>).id ?? (e as Record<string, unknown>).page_id ?? (e as Record<string, unknown>).url) : ''
      if (key && seen.has(key)) continue
      if (key) seen.add(key)
      fresh++
      out.push(e)
    }
    if (json.length < CANVAS_PAGE_SIZE) return out
    if (!fresh) {
      r.log('warn', `${what}: page ${n} repeated earlier entries; stopped with ${out.length} entries, the list may be incomplete`)
      return out
    }
  }
  r.log('warn', `${what}: stopped after ${CANVAS_MAX_PAGES} pages (${out.length} entries); the rest of the list is not read`)
  return out
}

async function listCourse(course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<CourseTree | null> {
  const where = canvasCourseFromUrl(course.courseUrl)
  if (!where || ctx.signal.aborted) return null
  const { origin, courseId } = where
  const r = makeReader(ctx)
  try {
    // Is this Canvas at all? Other sites have `/courses/{n}` too: anything but this course's own
    // record (a sign-in page, an error page, other JSON) means no, quietly.
    const infoUrl = canvasCourseInfoUrl(origin, courseId)
    const info = await r.get(infoUrl)
    const c = info.json as CanvasCourse | undefined
    if (!c || typeof c !== 'object' || Array.isArray(c) || idOf(c.id) !== courseId) {
      r.log('info', `no Canvas course data at this address (status ${info.res.status}) — ${redactUrlForTrace(infoUrl)}`)
      return null
    }

    const api = apiBase(origin, courseId)
    const [modules, assignments, topics, quizzes, pages, files] = await Promise.all([
      readPaged<CanvasModule>(`${api}/modules?include[]=items&include[]=content_details`, 'modules', r),
      readPaged<CanvasAssignment>(`${api}/assignments`, 'assignments', r),
      readPaged<CanvasDiscussionTopic>(`${api}/discussion_topics`, 'discussion topics', r),
      readPaged<CanvasQuiz>(`${api}/quizzes`, 'quizzes', r),
      readPaged<CanvasPage>(`${api}/pages`, 'pages', r),
      readPaged<CanvasFile>(`${api}/files`, 'files', r)
    ])
    // A module with more items than Canvas inlines comes without them: read them on their own
    await Promise.all(
      modules.map(async (m) => {
        const mid = idOf(m?.id)
        if (!mid || Array.isArray(m.items) || m.items_count === 0) return
        m.items = await readPaged<CanvasModuleItem>(`${api}/modules/${mid}/items?include[]=content_details`, `items of module "${str(m.name)}"`, r)
      })
    )
    if (ctx.signal.aborted) return null

    const tree = buildCanvasCourseTree({ origin, courseId, course: c, modules, assignments, topics, quizzes, pages, files }, course)
    if (!tree.nodes.length) {
      r.log('warn', `"${course.name}": the course answered but nothing in it could be listed`)
      return null
    }
    const count = (k: CourseNodeKind): number => tree.nodes.filter((n) => n.kind === k).length
    r.log(
      'info',
      `read "${course.name}": ${count('module')} modules, ${count('file')} files and pages, ${count('assignment')} assignments, ` +
        `${count('discussion')} discussions, ${count('quiz')} quizzes, ${tree.nodes.length} nodes in all`
    )
    return tree
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `course read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

async function readItem(tree: CourseTree, node: CourseNode, ctx: CourseSourceContext): Promise<CourseItemContent | null> {
  if (node.kind !== 'file' || !node.readable || ctx.signal.aborted) return null
  const where = canvasCourseFromUrl(tree.courseUrl)
  if (!where) return null
  const { origin, courseId } = where
  const r = makeReader(ctx)
  const asHtml = async (body: string, baseUrl: string): Promise<CourseItemContent | null> => {
    const doc = await ctx.readDocument(Buffer.from(body, 'utf8'), 'text/html', { signal: ctx.signal, baseUrl })
    return ctx.signal.aborted ? null : { nodeId: node.id, doc }
  }
  try {
    if (node.id === 'file:syllabus') {
      const url = canvasCourseInfoUrl(origin, courseId)
      const { res, json } = await r.get(url)
      const body = json && typeof json === 'object' ? (json as CanvasCourse).syllabus_body : undefined
      if (typeof body !== 'string') {
        r.log('warn', `syllabus not fetched (status ${res.status}) — ${redactUrlForTrace(url)}`)
        return null
      }
      return await asHtml(body, coursePage(origin, courseId, 'assignments/syllabus'))
    }
    if (node.id.startsWith('file:page-')) {
      const slug = pageSlug(node.id.slice('file:page-'.length))
      if (!slug) return null
      const url = canvasPageApiUrl(origin, courseId, slug)
      const { res, json } = await r.get(url)
      const body = json && typeof json === 'object' && !Array.isArray(json) ? (json as { body?: unknown }).body : undefined
      if (typeof body !== 'string') {
        r.log('warn', `page "${node.title}" not fetched (status ${res.status}) — ${redactUrlForTrace(url)}`)
        return null
      }
      return await asHtml(body, coursePage(origin, courseId, `pages/${slug}`))
    }
    const fileId = /^file:(\d+)$/.exec(node.id)?.[1]
    if (!fileId) return null
    const url = canvasFileContentUrl(origin, courseId, fileId)
    const { res } = await r.get(url)
    if (!res.ok || !res.bytes) {
      r.log('warn', `file "${node.title}" not fetched (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return null
    }
    // A web page instead of a document that is not one is a sign-in or error page, not the file
    if (/^text\/html\b/i.test(res.mime) && !/\.html?$/i.test(node.fileName || '')) {
      r.log('warn', `file "${node.title}": a web page came back instead of the file — ${redactUrlForTrace(url)}`)
      return null
    }
    const doc = await ctx.readDocument(res.bytes, node.fileName || res.mime || node.title, {
      signal: ctx.signal,
      baseUrl: coursePage(origin, courseId, `files/${fileId}`)
    })
    if (ctx.signal.aborted) return null
    return { nodeId: node.id, doc }
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `"${node.title}" read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

// ────────────────────────────────────────────────────────────────────────
// What is due, with the student's own state
// ────────────────────────────────────────────────────────────────────────

/** Hand-in states that mean the student's work is in (Submissions API `workflow_state`). */
const HANDED_IN_STATES = new Set(['submitted', 'pending_review', 'complete'])

const timeOf = (iso: string | null | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : NaN
}

const MAX_FEEDBACK_CHARS = 600

/** The newest comment on a hand-in that someone other than the student wrote (the instructor's feedback), or ''. */
export function instructorComment(sub: CanvasSubmission): string {
  const own = sub.user_id === null || sub.user_id === undefined ? '' : String(sub.user_id)
  const theirs = (sub.submission_comments ?? [])
    .filter((c) => c && typeof c.comment === 'string' && c.comment.trim() && own !== '' && String(c.author_id ?? '') !== own)
    .sort((a, b) => (timeOf(b.created_at) || 0) - (timeOf(a.created_at) || 0))
  const text = (theirs[0]?.comment ?? '').replace(/\s+/g, ' ').trim()
  return text.length > MAX_FEEDBACK_CHARS ? `${text.slice(0, MAX_FEEDBACK_CHARS).trimEnd()}…` : text
}

/**
 * Lays the student's own state over the tree's activities, from the assignment list read with
 * `include[]=submission` (Canvas keeps a graded discussion and a quiz as assignments too, so one
 * list speaks for all three kinds). Pure.
 *
 *   done      the hand-in is in (`submitted_at`, or a state that means so), or it is graded and
 *             Canvas does not call it missing (the instructor has settled it)
 *   exempt    `excused`
 *   canSubmit false when Canvas has locked it for this student; else true while `lock_at` is ahead
 *             or there is none
 *   hidden    also when it has not opened yet (`unlock_at` ahead)
 *
 * An activity with no assignment record keeps what the tree says and gets no state.
 */
export function applyCanvasSubmissions(
  activities: CourseDueItem[],
  assignments: CanvasAssignment[],
  now = Date.now()
): { items: CourseDueItem[]; joined: number } {
  const byNode = new Map<string, CanvasAssignment>()
  for (const a of assignments) {
    const identity = a && typeof a === 'object' ? assignmentIdentity(a, new Map()) : null
    if (identity && !byNode.has(identity.id)) byNode.set(identity.id, a)
  }
  let joined = 0
  const items = activities.map((item) => {
    const a = byNode.get(item.id)
    if (!a) return item
    joined++
    const out: CourseDueItem = { ...item, stateFrom: CANVAS_SOURCE_ID }
    const sub = a.submission && typeof a.submission === 'object' ? a.submission : null
    if (sub) {
      const state = str(sub.workflow_state)
      if (sub.excused === true) out.exempt = true
      else out.done = Boolean(str(sub.submitted_at)) || HANDED_IN_STATES.has(state) || (state === 'graded' && sub.missing !== true)
    }
    if (sub && sub.excused !== true && str(sub.workflow_state) === 'graded' && typeof sub.score === 'number' && Number.isFinite(sub.score) && sub.score >= 0 && typeof a.points_possible === 'number' && a.points_possible > 0) {
      const gradedAt = timeOf(sub.graded_at)
      const feedback = instructorComment(sub)
      out.result = { earned: sub.score, possible: a.points_possible, ...(Number.isFinite(gradedAt) ? { gradedAt: new Date(gradedAt).toISOString() } : {}), ...(feedback ? { feedback } : {}) }
    }
    const opens = timeOf(a.unlock_at)
    if (Number.isFinite(opens) && opens > now) out.hidden = true
    const closes = timeOf(a.lock_at)
    if (Number.isFinite(closes)) out.closesAt = new Date(closes).toISOString()
    if (a.locked_for_user === true) out.canSubmit = false
    else out.canSubmit = Number.isFinite(closes) ? closes > now : true
    if (!out.dueAt) {
      const due = timeOf(a.due_at)
      if (Number.isFinite(due)) out.dueAt = new Date(due).toISOString()
    }
    // The same record says how it is handed in, when the tree's own read did not
    const how = canvasHandIn(a)
    if (how.handIn && !item.handIn) out.handIn = how.handIn
    if (how.handInFileTypes && !out.handInFileTypes) out.handInFileTypes = how.handInFileTypes
    return out
  })
  return { items, joined }
}

async function listDue(course: { name: string; courseUrl: string }, ctx: CourseSourceContext, given?: CourseTree): Promise<CourseDueItem[] | null> {
  const where = canvasCourseFromUrl(given?.courseUrl || course.courseUrl)
  if (!where || ctx.signal.aborted) return null
  const r = makeReader(ctx)
  try {
    const tree = given ?? (await listCourse(course, ctx))
    if (!tree || ctx.signal.aborted) return null
    const activities = dueItemsFromTree(tree, { includeUndated: true })
    const assignments = await readPaged<CanvasAssignment>(`${apiBase(where.origin, where.courseId)}/assignments?include[]=submission&include[]=submission_comments`, 'assignments with the student’s hand-ins', r)
    if (ctx.signal.aborted) return null
    if (!assignments.length) return activities.filter((i) => i.dueAt) // no information: dates only
    const { items, joined } = applyCanvasSubmissions(activities, assignments)
    r.log('info', `due list "${course.name}": ${items.filter((i) => i.dueAt).length} dated activities, state for ${joined}`)
    return items.filter((i) => i.dueAt)
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `due list failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

export const canvasCourseSource: CourseSource = {
  id: CANVAS_SOURCE_ID,
  canServe: (courseUrl: string) => canvasCourseFromUrl(courseUrl) !== null,
  listCourse,
  readItem,
  listDue
}
