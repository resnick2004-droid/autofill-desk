/**
 * Read-only course connector for D2L Brightspace (R2, portal/course/course-source.ts).
 *
 * The one place D2L-specific knowledge lives (owner-approved: a small read-only connector per major
 * portal behind one universal interface). It reads the course through the portal's own data
 * interface, reached with the student's signed-in tab (`PortalFetch`, GET only):
 *
 *   GET /d2l/api/versions/                                   → the `le` API version
 *   GET /d2l/api/le/{v}/{ou}/content/toc                     → modules and topics (the tree)
 *   GET /d2l/api/le/{v}/{ou}/dropbox/folders/                → upload folders (instructions, due, files)
 *   GET /d2l/api/le/{v}/{ou}/discussions/forums/             → forums
 *   GET /d2l/api/le/{v}/{ou}/discussions/forums/{f}/topics/  → discussion topics
 *   GET /d2l/api/le/{v}/{ou}/quizzes/ (+ its `Next` pages)   → quizzes (never an attempt)
 *   GET {file address}                                       → one file's bytes (readItem)
 *   GET /d2l/api/le/{v}/{ou}/content/myItems/ (+ `Next` pages) → the student's own state of each
 *                                                              scheduled item (listDue)
 *   GET /d2l/api/le/{v}/{ou}/dropbox/folders/{id}/submissions/mysubmissions/ and …/folders/{id}
 *                                                            → an upload folder the list above is
 *                                                              silent on: handed in or not, still taken
 *
 * Nothing else is ever requested. No school's host, org unit or course appears here.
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
import { isSameItemAddress } from '../course-select'
import { normalizeFileTypes } from '../hand-in'

export const D2L_SOURCE_ID = 'd2l'
/** Used when the versions list cannot be read (known to work on current Brightspace). */
export const D2L_FALLBACK_LE_VERSION = '1.100'
const MAX_QUIZ_PAGES = 50

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Raw shapes (only the fields read; everything optional — the portal's JSON is not trusted)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface D2lRichText {
  Text?: string | null
  Html?: string | null
}

export interface D2lTopic {
  TopicId?: number | string
  Identifier?: string
  TypeIdentifier?: string
  Title?: string
  Url?: string | null
  ToolItemId?: number | string | null
  SortOrder?: number
  IsHidden?: boolean
  IsBroken?: boolean
  Description?: D2lRichText | null
}

export interface D2lModule {
  ModuleId?: number | string
  Title?: string
  SortOrder?: number
  IsHidden?: boolean
  Description?: D2lRichText | null
  Modules?: D2lModule[] | null
  Topics?: D2lTopic[] | null
}

export interface D2lToc {
  Modules?: D2lModule[] | null
}

export interface D2lFolder {
  Id?: number | string
  Name?: string
  CustomInstructions?: D2lRichText | null
  Attachments?: Array<{ FileId?: number | string; FileName?: string; Size?: number }> | null
  LinkAttachments?: Array<{ LinkId?: number | string; LinkName?: string; Href?: string }> | null
  DueDate?: string | null
  IsHidden?: boolean
  Assessment?: { ScoreDenominator?: number | null; Rubrics?: unknown[] | null } | null
  /** How it is handed in (Dropbox SUBMISSIONTYPE_T): 0 a file, 1 typed text, 2 on paper, 3 observed in person. */
  SubmissionType?: number | null
  /**
   * The file extensions the folder takes, when the instructor listed them. (`AllowableFileType`, a
   * number naming a preset, is not read: its values are not verified here.)
   */
  CustomAllowableFileTypes?: string[] | null
}

const D2L_SUBMISSION_TYPE: Record<number, CourseHandIn> = { 0: 'file', 1: 'text', 2: 'none', 3: 'none' }

/** An upload folder's hand-in, from its own record (facts only); nothing known → {}. */
export function d2lFolderHandIn(f: Pick<D2lFolder, 'SubmissionType' | 'CustomAllowableFileTypes'> | null | undefined): { handIn?: CourseHandIn[]; handInFileTypes?: string[] } {
  const how = typeof f?.SubmissionType === 'number' ? D2L_SUBMISSION_TYPE[f.SubmissionType] : undefined
  if (!how) return {}
  const fileTypes = how === 'file' ? normalizeFileTypes(f?.CustomAllowableFileTypes) : undefined
  return { handIn: [how], ...(fileTypes ? { handInFileTypes: fileTypes } : {}) }
}

export interface D2lForum {
  ForumId?: number | string
  Name?: string
  Description?: D2lRichText | null
  IsHidden?: boolean
}

export interface D2lDiscussionTopic {
  TopicId?: number | string
  ForumId?: number | string
  Name?: string
  Description?: D2lRichText | null
  DueDate?: string | null
  IsHidden?: boolean
}

export interface D2lQuiz {
  QuizId?: number | string
  Name?: string
  IsActive?: boolean
  IsHidden?: boolean
  Instructions?: { Text?: D2lRichText | null; IsDisplayed?: boolean } | null
  Description?: { Text?: D2lRichText | null; IsDisplayed?: boolean } | null
  DueDate?: string | null
}

/** Everything the portal answered, ready to be turned into a tree (pure step, tested offline). */
export interface D2lCourseData {
  origin: string
  ou: string
  version: string
  toc: D2lToc
  folders: D2lFolder[]
  forums: Array<{ forum: D2lForum; topics: D2lDiscussionTopic[] }>
  quizzes: D2lQuiz[]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Addresses
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The course's origin and org unit id from any address inside it: `?ou=` wins, otherwise the first
 * all-digit path segment after `/d2l/` (`/d2l/home/{ou}`, `/d2l/le/content/{ou}/…`,
 * `/d2l/le/{ou}/discussions/…`). null when the address is not a D2L course address.
 */
export function d2lCourseFromUrl(courseUrl: string): { origin: string; ou: string } | null {
  let u: URL
  try {
    u = new URL(courseUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const segments = u.pathname.split('/')
  const d2lAt = segments.findIndex((s) => s.toLowerCase() === 'd2l')
  if (d2lAt < 0) return null
  for (const [k, v] of u.searchParams) {
    if (k.toLowerCase() === 'ou' && /^\d+$/.test(v)) return { origin: u.origin, ou: v }
  }
  const seg = segments.slice(d2lAt + 1).find((s) => /^\d+$/.test(s))
  return seg ? { origin: u.origin, ou: seg } : null
}

function apiBase(origin: string, version: string, ou: string): string {
  return `${origin}/d2l/api/le/${version}/${ou}`
}

export function d2lViewContentUrl(origin: string, ou: string, topicId: string): string {
  return `${origin}/d2l/le/content/${ou}/viewContent/${topicId}/View`
}

export function d2lModuleUrl(origin: string, ou: string, moduleId: string): string {
  return `${origin}/d2l/le/content/${ou}/Home?itemIdentifier=D2L.LE.Content.ContentObject.ModuleCO-${moduleId}`
}

export function d2lFolderUrl(origin: string, ou: string, folderId: string): string {
  return `${origin}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${folderId}&ou=${ou}`
}

export function d2lChecklistUrl(origin: string, ou: string, checklistId: string): string {
  return `${origin}/d2l/lms/checklist/checklist.d2l?ou=${ou}&checklistId=${checklistId}`
}

export function d2lDiscussionTopicUrl(origin: string, ou: string, topicId: string): string {
  return `${origin}/d2l/le/${ou}/discussions/topics/${topicId}/View`
}

export function d2lQuizUrl(origin: string, ou: string, quizId: string): string {
  return `${origin}/d2l/lms/quizzing/user/quiz_summary.d2l?qi=${quizId}&ou=${ou}`
}

export function d2lAttachmentUrl(origin: string, version: string, ou: string, folderId: string, fileId: string): string {
  return `${apiBase(origin, version, ou)}/dropbox/folders/${folderId}/attachments/${fileId}`
}

const QUICKLINK_PATH = '/d2l/common/dialogs/quicklink/quicklink.d2l'

/**
 * A content topic that links to an activity: `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=…&type=…&rcode=…`
 * (the parameter is spelled `rcode` or `rCode`). Returns the activity type and the address keeping
 * only the identifying parameters, in their original spelling.
 */
export function parseD2lQuickLink(rawUrl: string, origin: string): { type: string; url: string } | null {
  let u: URL
  try {
    u = new URL(rawUrl, `${origin}/`)
  } catch {
    return null
  }
  if (u.origin !== origin || u.pathname.toLowerCase() !== QUICKLINK_PATH) return null
  let type = ''
  const keep = new URLSearchParams()
  for (const [k, v] of u.searchParams) {
    const key = k.toLowerCase()
    if (key === 'type') type = v.toLowerCase()
    if (key === 'ou' || key === 'type' || key === 'rcode') keep.append(k, v)
  }
  if (!type) return null
  const q = keep.toString()
  return { type, url: `${u.origin}${u.pathname}${q ? `?${q}` : ''}` }
}

export function activityKindForQuickLinkType(type: string): CourseNodeKind {
  switch (type.toLowerCase()) {
    case 'dropbox':
      return 'assignment'
    case 'discuss':
      return 'discussion'
    case 'quiz':
      return 'quiz'
    case 'lti':
      return 'tool'
    case 'checklist':
      return 'checklist'
    default:
      return 'other'
  }
}

const MEDIA_EXT = new Set([
  'mp4', 'm4v', 'mov', 'avi', 'wmv', 'webm', 'mkv', 'flv', 'mpg', 'mpeg',
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'wma',
  'jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'heic', 'svg', 'ico'
])

export function isMediaFileName(name: string): boolean {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim())
  return !!m && MEDIA_EXT.has(m[1].toLowerCase())
}

/**
 * The address of a stored course file. The table of contents gives it as a site-relative path that
 * may or may not be percent-encoded, and a file name can hold characters an address treats as
 * syntax ("Quiz #5 review.pdf", "Why now?.pdf"): read as an address, everything after the "#"
 * would be dropped and the request would miss the file. So the whole value is a path: each
 * segment is decoded when it can be and encoded again.
 */
export function d2lStoredFileUrl(rawUrl: string, origin: string): URL | null {
  const raw = (rawUrl || '').trim()
  if (!raw) return null
  try {
    if (!raw.startsWith('/')) {
      const abs = new URL(raw, `${origin}/`)
      return abs.origin === origin ? abs : null
    }
    const path = raw
      .split('/')
      .map((seg) => {
        let plain = seg
        try {
          plain = decodeURIComponent(seg)
        } catch {
          plain = seg
        }
        return encodeURIComponent(plain)
      })
      .join('/')
    return new URL(`${origin}${path}`)
  } catch {
    return null
  }
}

function fileNameFromPath(pathname: string): string {
  const last = pathname.split('/').filter(Boolean).pop() || ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Markup → plain text and links
// ─────────────────────────────────────────────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©', reg: '®',
  trade: '™', deg: '°', times: '×', divide: '÷', laquo: '«', raquo: '»', shy: '', zwnj: '', zwj: '',
  euro: '€', pound: '£', cent: '¢', sect: '§', para: '¶', plusmn: '±', frac12: '½', frac14: '¼',
  frac34: '¾', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', oacute: 'ó', iacute: 'í',
  uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä'
}

export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named === undefined ? whole : named
  })
}

const BLOCK_TAGS =
  'p|div|section|article|header|footer|aside|nav|main|blockquote|pre|table|thead|tbody|tfoot|tr|ul|ol|dl|dt|dd|h[1-6]|figure|figcaption|hr|address|details|summary'

/** Whole plain text of a piece of markup: block tags → line breaks, entities decoded, scripts dropped. */
export function htmlToPlainText(html: string): string {
  if (!html) return ''
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '')
    .replace(/<\/?(td|th)\b[^>]*>/gi, ' ')
    .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n')
    .replace(/<[^>]*>/g, '')
  s = decodeHtmlEntities(s).replace(/ /g, ' ').replace(/\r\n?/g, '\n')
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Every `<a href>` and embedded frame in the markup, absolute against the origin, with its text. */
export function extractHtmlLinks(html: string, origin: string): CourseLink[] {
  if (!html) return []
  const out: CourseLink[] = []
  const seen = new Set<string>()
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const attr = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[1])
    if (!attr) continue
    const raw = decodeHtmlEntities((attr[1] ?? attr[2] ?? attr[3] ?? '').trim())
    if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(raw)) continue
    let href: string
    try {
      const u = new URL(raw, `${origin}/`)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      href = u.toString()
    } catch {
      continue
    }
    if (seen.has(href)) continue
    seen.add(href)
    const text = htmlToPlainText(m[2]).replace(/\s+/g, ' ').trim()
    out.push({ text: text || href, href })
  }
  // An embedded frame is a link to what it shows: a description that only embeds its post board or
  // document has no anchor at all (same rule as document-reader.ts extractHtmlLinks)
  const frameRe = /<(?:iframe|frame|embed)\b([^>]*)>/gi
  while ((m = frameRe.exec(html))) {
    const attr = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[1])
    if (!attr) continue
    const raw = decodeHtmlEntities((attr[1] ?? attr[2] ?? attr[3] ?? '').trim())
    if (!raw || /^(javascript|about|data|blob):/i.test(raw)) continue
    let href: string
    try {
      const u = new URL(raw, `${origin}/`)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      href = u.toString()
    } catch {
      continue
    }
    if (seen.has(href)) continue
    seen.add(href)
    const label = /\b(?:title|aria-label|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1])
    const text = label ? decodeHtmlEntities(label[1] ?? label[2] ?? '').replace(/\s+/g, ' ').trim() : ''
    out.push({ text: text || href, href })
  }
  return out
}

function richText(rt: D2lRichText | null | undefined): string {
  if (!rt) return ''
  const text = typeof rt.Text === 'string' ? rt.Text.trim() : ''
  if (text) return text
  return typeof rt.Html === 'string' ? htmlToPlainText(rt.Html) : ''
}

function richLinks(rt: D2lRichText | null | undefined, origin: string): CourseLink[] {
  return rt && typeof rt.Html === 'string' ? extractHtmlLinks(rt.Html, origin) : []
}

function mergeLinks(...lists: CourseLink[][]): CourseLink[] {
  const seen = new Set<string>()
  const out: CourseLink[] = []
  for (const l of lists.flat()) {
    if (seen.has(l.href)) continue
    seen.add(l.href)
    out.push(l)
  }
  return out
}

/**
 * A rubric attached to an upload folder, as text. The shape is read tolerantly (name, description,
 * criteria with their level cells); anything not found is simply left out.
 */
export function rubricToText(rubric: unknown): string {
  if (!rubric || typeof rubric !== 'object') return ''
  const r = rubric as Record<string, unknown>
  const lines: string[] = []
  const name = str(r.Name)
  if (name) lines.push(`Rubric: ${name}`)
  const desc = richText(r.Description as D2lRichText)
  if (desc) lines.push(desc)
  const groups = Array.isArray(r.CriteriaGroups) ? (r.CriteriaGroups as Array<Record<string, unknown>>) : []
  for (const g of groups) {
    const levels = Array.isArray(g.Levels) ? (g.Levels as Array<Record<string, unknown>>) : []
    const criteria = Array.isArray(g.Criteria) ? (g.Criteria as Array<Record<string, unknown>>) : []
    for (const c of criteria) {
      const cname = str(c.Name)
      if (!cname) continue
      lines.push(`- ${cname}`)
      const cells = Array.isArray(c.Cells) ? (c.Cells as Array<Record<string, unknown>>) : []
      cells.forEach((cell, i) => {
        const level = levels[i] ? str(levels[i].Name) : ''
        const pts = typeof cell.Points === 'number' ? cell.Points : levels[i] && typeof levels[i].Points === 'number' ? (levels[i].Points as number) : null
        const text = richText(cell.Description as D2lRichText) || richText(cell.Feedback as D2lRichText)
        const head = [level, pts !== null ? `${pts} pts` : ''].filter(Boolean).join(', ')
        if (head || text) lines.push(`  ${head ? `${head}: ` : ''}${text}`.trimEnd())
      })
    }
  }
  return lines.join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Building the tree (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
}

function idOf(v: unknown): string {
  const s = str(v)
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : ''
}

function isoDate(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

function stripQuery(u: URL): string {
  return `${u.origin}${u.pathname}`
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

function folderDescription(f: D2lFolder): string {
  const parts = [richText(f.CustomInstructions)]
  for (const r of Array.isArray(f.Assessment?.Rubrics) ? f.Assessment!.Rubrics! : []) parts.push(rubricToText(r))
  return parts.filter(Boolean).join('\n\n')
}

function folderLinks(f: D2lFolder, origin: string): CourseLink[] {
  const attached: CourseLink[] = []
  for (const l of Array.isArray(f.LinkAttachments) ? f.LinkAttachments : []) {
    const raw = str(l?.Href)
    if (!raw || /^(javascript|mailto):/i.test(raw)) continue
    try {
      const u = new URL(raw, `${origin}/`)
      if (u.protocol === 'http:' || u.protocol === 'https:') attached.push({ text: str(l.LinkName) || u.toString(), href: u.toString() })
    } catch {
      /* not an address */
    }
  }
  return mergeLinks(richLinks(f.CustomInstructions, origin), attached)
}

function quizParts(q: D2lQuiz): D2lRichText[] {
  const out: D2lRichText[] = []
  if (q.Description && q.Description.IsDisplayed !== false && q.Description.Text) out.push(q.Description.Text)
  if (q.Instructions && q.Instructions.IsDisplayed !== false && q.Instructions.Text) out.push(q.Instructions.Text)
  return out
}

function attachmentDrafts(f: D2lFolder, folderId: string, data: D2lCourseData): Draft[] {
  const out: Draft[] = []
  for (const a of Array.isArray(f.Attachments) ? f.Attachments : []) {
    const fileId = idOf(a?.FileId)
    if (!fileId) continue
    const fileName = str(a.FileName) || `attachment-${fileId}`
    out.push(
      draft(
        {
          id: `file:att-${folderId}-${fileId}`,
          kind: 'file',
          title: fileName,
          fileName,
          // The API address is the file's content address (see readItem); it also opens the file.
          altUrls: [d2lAttachmentUrl(data.origin, data.version, data.ou, folderId, fileId)],
          readable: !isMediaFileName(fileName)
        },
        0,
        out.length
      )
    )
  }
  return out
}

/** One activity node from its list entry (folder / discussion topic / quiz). */
function activityFromList(
  kind: 'assignment' | 'discussion' | 'quiz',
  id: string,
  data: D2lCourseData,
  entry: { folder?: D2lFolder; topic?: D2lDiscussionTopic; forum?: D2lForum; quiz?: D2lQuiz },
  title: string
): Draft {
  const { origin, ou } = data
  if (kind === 'assignment' && entry.folder) {
    const f = entry.folder
    const d = withText(
      draft({ id: `assignment:${id}`, kind, title, url: d2lFolderUrl(origin, ou, id), readable: false }),
      folderDescription(f),
      folderLinks(f, origin)
    )
    const due = isoDate(f.DueDate)
    if (due) d.dueAt = due
    if (f.IsHidden) d.hidden = true
    const how = d2lFolderHandIn(f)
    if (how.handIn) d.handIn = how.handIn
    if (how.handInFileTypes) d.handInFileTypes = how.handInFileTypes
    d.children.push(...attachmentDrafts(f, id, data))
    return d
  }
  if (kind === 'discussion' && entry.topic) {
    const t = entry.topic
    const d = withText(
      draft({ id: `discussion:${id}`, kind, title, url: d2lDiscussionTopicUrl(origin, ou, id), readable: false }),
      richText(t.Description),
      richLinks(t.Description, origin)
    )
    const due = isoDate(t.DueDate)
    if (due) d.dueAt = due
    if (t.IsHidden || entry.forum?.IsHidden) d.hidden = true
    return d
  }
  const q = entry.quiz as D2lQuiz
  const parts = quizParts(q)
  const d = withText(
    draft({ id: `quiz:${id}`, kind: 'quiz', title, url: d2lQuizUrl(origin, ou, id), readable: false }),
    parts.map(richText).filter(Boolean).join('\n\n'),
    mergeLinks(...parts.map((p) => richLinks(p, origin)))
  )
  const due = isoDate(q.DueDate)
  if (due) d.dueAt = due
  if (q.IsHidden || q.IsActive === false) d.hidden = true
  return d
}

/**
 * Turns what the portal answered into a course tree. Pure: no requests, no clock except `readAt`.
 */
export function buildD2lCourseTree(data: D2lCourseData, course: { name: string; courseUrl: string }, readAt = Date.now()): CourseTree {
  const { origin, ou } = data

  const folders = new Map<string, D2lFolder>()
  for (const f of data.folders) {
    const id = idOf(f?.Id)
    if (id && !folders.has(id)) folders.set(id, f)
  }
  const topics = new Map<string, { topic: D2lDiscussionTopic; forum: D2lForum }>()
  for (const { forum, topics: ts } of data.forums) {
    for (const t of ts) {
      const id = idOf(t?.TopicId)
      if (id && !topics.has(id)) topics.set(id, { topic: t, forum })
    }
  }
  const quizzes = new Map<string, D2lQuiz>()
  for (const q of data.quizzes) {
    const id = idOf(q?.QuizId)
    if (id && !quizzes.has(id)) quizzes.set(id, q)
  }

  const linkedActivity = new Set<string>() // `assignment:5`, `discussion:9`, `quiz:3`

  const topicDraft = (t: D2lTopic, seq: number, underHidden: boolean): Draft | null => {
    const topicId = idOf(t?.TopicId)
    if (!topicId) return null
    const title = str(t.Title) || 'Untitled'
    const type = str(t.TypeIdentifier).toLowerCase()
    const rawUrl = str(t.Url)
    const viewUrl = d2lViewContentUrl(origin, ou, topicId)
    const hidden = !!t.IsHidden || underHidden
    const desc = richText(t.Description)
    const links = richLinks(t.Description, origin)
    let d: Draft | null = null

    if (type === 'file') {
      const fileUrl = d2lStoredFileUrl(rawUrl, origin)
      const fileName = fileUrl ? fileNameFromPath(fileUrl.pathname) : ''
      d = draft(
        {
          id: `file:${topicId}`,
          kind: 'file',
          title,
          url: viewUrl,
          ...(fileUrl ? { altUrls: [stripQuery(fileUrl)] } : {}),
          ...(fileName ? { fileName } : {}),
          readable: !!fileUrl && !t.IsBroken && !isMediaFileName(fileName || title)
        },
        t.SortOrder ?? 0,
        seq
      )
    } else if (type === 'link') {
      const quick = rawUrl ? parseD2lQuickLink(rawUrl, origin) : null
      if (quick) {
        const kind = activityKindForQuickLinkType(quick.type)
        const toolItemId = idOf(t.ToolItemId)
        if (kind === 'assignment' || kind === 'discussion' || kind === 'quiz') {
          const key = toolItemId ? `${kind}:${toolItemId}` : `${kind}:toc-${topicId}`
          if (linkedActivity.has(key)) return null // the same activity linked twice: keep the first
          linkedActivity.add(key)
          const entry =
            kind === 'assignment'
              ? folders.get(toolItemId) && { folder: folders.get(toolItemId) }
              : kind === 'discussion'
                ? topics.get(toolItemId)
                : quizzes.get(toolItemId) && { quiz: quizzes.get(toolItemId) }
          if (toolItemId && entry) {
            d = activityFromList(kind, toolItemId, data, entry, title)
            if (!d.description && desc) withText(d, desc, d.descriptionLinks ?? links)
          } else {
            const url =
              !toolItemId
                ? viewUrl
                : kind === 'assignment'
                  ? d2lFolderUrl(origin, ou, toolItemId)
                  : kind === 'discussion'
                    ? d2lDiscussionTopicUrl(origin, ou, toolItemId)
                    : d2lQuizUrl(origin, ou, toolItemId)
            d = withText(draft({ id: key, kind, title, url, readable: false }), desc, links)
            if (hidden) d.hidden = true
          }
          d.altUrls = [...(d.url === viewUrl ? [] : [viewUrl]), quick.url]
        } else {
          // A self-tracking list is also reached at its tool's own address (a portal home page links it there)
          const own = kind === 'checklist' && /^\d+$/.test(toolItemId) ? [d2lChecklistUrl(origin, ou, toolItemId)] : []
          d = withText(draft({ id: `${kind}:${topicId}`, kind, title, url: viewUrl, altUrls: [quick.url, ...own], readable: false }), desc, links)
          if (hidden) d.hidden = true
        }
        d.sort = t.SortOrder ?? 0
        d.seq = seq
        return d
      }
      let target: URL | null = null
      try {
        target = rawUrl ? new URL(rawUrl, `${origin}/`) : null
      } catch {
        target = null
      }
      if (target && (target.protocol === 'http:' || target.protocol === 'https:')) {
        if (target.origin !== origin) {
          d = draft({ id: `link:${topicId}`, kind: 'link', title, url: target.toString(), altUrls: [viewUrl], readable: false }, t.SortOrder ?? 0, seq)
        } else {
          const kind: CourseNodeKind = /\/(lti|ext\/rp)\//i.test(target.pathname) ? 'tool' : 'other'
          d = draft({ id: `${kind}:${topicId}`, kind, title, url: viewUrl, altUrls: [target.toString()], readable: false }, t.SortOrder ?? 0, seq)
        }
      }
    }
    if (!d) d = draft({ id: `other:${topicId}`, kind: 'other', title, url: viewUrl, readable: false }, t.SortOrder ?? 0, seq)
    withText(d, d.description ?? desc, d.descriptionLinks ?? links)
    if (hidden) d.hidden = true
    return d
  }

  const moduleDraft = (m: D2lModule, seq: number, underHidden: boolean): Draft | null => {
    const moduleId = idOf(m?.ModuleId)
    if (!moduleId) return null
    const hidden = !!m.IsHidden || underHidden
    const d = withText(
      draft(
        { id: `module:${moduleId}`, kind: 'module', title: str(m.Title) || 'Untitled', url: d2lModuleUrl(origin, ou, moduleId), readable: false },
        m.SortOrder ?? 0,
        seq
      ),
      richText(m.Description),
      richLinks(m.Description, origin)
    )
    if (hidden) d.hidden = true
    let n = 0
    for (const sub of Array.isArray(m.Modules) ? m.Modules : []) {
      const c = moduleDraft(sub, n++, hidden)
      if (c) d.children.push(c)
    }
    for (const t of Array.isArray(m.Topics) ? m.Topics : []) {
      const c = topicDraft(t, n++, hidden)
      if (c) d.children.push(c)
    }
    return d
  }

  const roots: Draft[] = []
  let seq = 0
  for (const m of Array.isArray(data.toc?.Modules) ? data.toc.Modules : []) {
    const d = moduleDraft(m, seq++, false)
    if (d) roots.push(d)
  }
  sortDrafts(roots)

  // Activities the table of contents does not link, in groups after the real modules.
  const groups: Draft[] = []
  const unlinkedFolders = [...folders.keys()].filter((id) => !linkedActivity.has(`assignment:${id}`))
  if (unlinkedFolders.length) {
    const g = draft({ id: 'module:assignments', kind: 'module', title: 'Assignments', readable: false })
    for (const id of unlinkedFolders) {
      const f = folders.get(id)!
      g.children.push(activityFromList('assignment', id, data, { folder: f }, str(f.Name) || 'Untitled'))
    }
    groups.push(g)
  }
  const forumGroups: Draft[] = []
  for (const { forum, topics: ts } of data.forums) {
    const forumId = idOf(forum?.ForumId)
    if (!forumId) continue
    const children: Draft[] = []
    for (const t of ts) {
      const id = idOf(t?.TopicId)
      if (!id || linkedActivity.has(`discussion:${id}`) || topics.get(id)?.topic !== t) continue
      children.push(activityFromList('discussion', id, data, { topic: t, forum }, str(t.Name) || 'Untitled'))
    }
    if (!children.length) continue
    const fd = withText(
      draft({ id: `module:forum-${forumId}`, kind: 'module', title: str(forum.Name) || 'Forum', readable: false }),
      richText(forum.Description),
      richLinks(forum.Description, origin)
    )
    if (forum.IsHidden) fd.hidden = true
    fd.children = children
    forumGroups.push(fd)
  }
  if (forumGroups.length) {
    const g = draft({ id: 'module:discussions', kind: 'module', title: 'Discussions', readable: false })
    g.children = forumGroups
    groups.push(g)
  }
  const unlinkedQuizzes = [...quizzes.keys()].filter((id) => !linkedActivity.has(`quiz:${id}`))
  if (unlinkedQuizzes.length) {
    const g = draft({ id: 'module:quizzes', kind: 'module', title: 'Quizzes', readable: false })
    for (const id of unlinkedQuizzes) {
      const q = quizzes.get(id)!
      g.children.push(activityFromList('quiz', id, data, { quiz: q }, str(q.Name) || 'Untitled'))
    }
    groups.push(g)
  }

  // Parents before children, siblings in order; an id seen twice keeps its first node.
  const nodes: CourseNode[] = []
  const usedIds = new Set<string>()
  const emit = (list: Draft[], parentId: string | null): void => {
    let order = 0
    for (const d of list) {
      if (usedIds.has(d.id)) continue
      usedIds.add(d.id)
      const { children, sort: _sort, seq: _seq, ...node } = d
      void _sort
      void _seq
      nodes.push({ ...node, parentId, order: order++ })
      emit(children, d.id)
    }
  }
  emit([...roots, ...groups], null)

  return { version: 1, sourceId: D2L_SOURCE_ID, courseName: course.name, courseUrl: course.courseUrl, readAt, nodes }
}

/** Modules and topics of one parent interleave by `SortOrder`; ties keep the portal's order. */
function sortDrafts(list: Draft[]): void {
  list.sort((a, b) => a.sort - b.sort || a.seq - b.seq)
  for (const d of list) if (d.kind === 'module') sortDrafts(d.children)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading the portal
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The body as JSON, or undefined when it is not (a sign-in page, an error page, empty). */
export function parsePortalJson(res: PortalFetchResult): unknown {
  if (!res.ok || !res.bytes || !res.bytes.length) return undefined
  const text = res.bytes
    .toString('utf8')
    .replace(/^﻿/, '')
    .replace(/^\s*while\s*\(\s*1\s*\)\s*;/, '')
    .trim()
  if (text[0] !== '{' && text[0] !== '[') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

interface Reader {
  get: (url: string) => Promise<{ res: PortalFetchResult; json: unknown }>
  log: (level: 'info' | 'warn', msg: string) => void
}

function makeReader(ctx: CourseSourceContext): Reader {
  const log = (level: 'info' | 'warn', msg: string): void => {
    try {
      ctx.onLog?.(level, `d2l: ${msg}`)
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

async function discoverVersion(origin: string, r: Reader): Promise<string> {
  const { json } = await r.get(`${origin}/d2l/api/versions/`)
  if (Array.isArray(json)) {
    const le = json.find((e) => e && typeof e === 'object' && str((e as Record<string, unknown>).ProductCode).toLowerCase() === 'le')
    const v = le ? str((le as Record<string, unknown>).LatestVersion) : ''
    if (/^\d+\.\d+$/.test(v)) return v
  }
  r.log('warn', `API versions not readable, using ${D2L_FALLBACK_LE_VERSION}`)
  return D2L_FALLBACK_LE_VERSION
}

/** A list endpoint: 403/404 (tool turned off) or anything unreadable is an empty list, logged once. */
async function readList<T>(url: string, what: string, r: Reader, pick: (json: unknown) => T[] | null): Promise<T[]> {
  const { res, json } = await r.get(url)
  const list = json === undefined ? null : pick(json)
  if (!list) {
    r.log('warn', `${what} not available (status ${res.status}) — ${redactUrlForTrace(url)}`)
    return []
  }
  return list
}

const asArray = <T>(json: unknown): T[] | null => (Array.isArray(json) ? (json as T[]) : null)

/**
 * A paged list (`{ Objects: [...], Next }`, or a bare array): every page, following `Next` only to a
 * further page of the same list. null when the first page is not readable (logged once).
 */
async function readObjectPages<T>(first: string, what: string, origin: string, r: Reader): Promise<T[] | null> {
  const allowedPath = new URL(first).pathname.replace(/\/$/, '')
  const out: T[] = []
  const seen = new Set<string>()
  let next: string | null = first
  for (let page = 0; next && page < MAX_QUIZ_PAGES; page++) {
    seen.add(next)
    let more: string | null = null
    let readable = false
    const items = await readList<T>(next, page ? `${what} (next page)` : what, r, (json) => {
      if (Array.isArray(json)) {
        readable = true
        return json as T[]
      }
      if (!json || typeof json !== 'object') return null
      const o = json as Record<string, unknown>
      if (!Array.isArray(o.Objects)) return null
      readable = true
      const n = str(o.Next)
      if (n) {
        try {
          const u = new URL(n, `${origin}/`)
          // Only the list itself (a further page of it) is ever followed.
          if (u.origin === origin && u.pathname.replace(/\/$/, '') === allowedPath && !seen.has(u.toString())) more = u.toString()
          else r.log('warn', `${what} next page ignored — ${redactUrlForTrace(u.toString())}`)
        } catch {
          /* not an address */
        }
      }
      return o.Objects as T[]
    })
    if (!readable && page === 0) return null
    out.push(...items)
    next = more
  }
  return out
}

async function readQuizzes(base: string, origin: string, r: Reader): Promise<D2lQuiz[]> {
  return (await readObjectPages<D2lQuiz>(`${base}/quizzes/`, 'quizzes', origin, r)) ?? []
}

async function listCourse(course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<CourseTree | null> {
  const where = d2lCourseFromUrl(course.courseUrl)
  if (!where || ctx.signal.aborted) return null
  const r = makeReader(ctx)
  try {
    const version = await discoverVersion(where.origin, r)
    return await readCourseTree(course, where, version, r, ctx)
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `course read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

async function readCourseTree(
  course: { name: string; courseUrl: string },
  where: { origin: string; ou: string },
  version: string,
  r: Reader,
  ctx: CourseSourceContext
): Promise<CourseTree | null> {
  const { origin, ou } = where
  const base = apiBase(origin, version, ou)
  const tocUrl = `${base}/content/toc`
  const toc = await r.get(tocUrl)
  const tocJson = toc.json as D2lToc | undefined
  if (!tocJson || typeof tocJson !== 'object' || Array.isArray(tocJson) || !Array.isArray(tocJson.Modules)) {
    r.log('warn', `table of contents not readable (status ${toc.res.status}) — ${redactUrlForTrace(tocUrl)}`)
    return null
  }

  const [folders, forums, quizzes] = await Promise.all([
    readList<D2lFolder>(`${base}/dropbox/folders/`, 'upload folders', r, asArray),
    readList<D2lForum>(`${base}/discussions/forums/`, 'discussion forums', r, asArray),
    readQuizzes(base, origin, r)
  ])
  const forumData = await Promise.all(
    forums
      .filter((f) => idOf(f?.ForumId))
      .map(async (forum) => ({
        forum,
        topics: await readList<D2lDiscussionTopic>(
          `${base}/discussions/forums/${idOf(forum.ForumId)}/topics/`,
          `topics of forum "${str(forum.Name)}"`,
          r,
          asArray
        )
      }))
  )
  if (ctx.signal.aborted) return null

  const tree = buildD2lCourseTree({ origin, ou, version, toc: tocJson, folders, forums: forumData, quizzes }, course)
  const count = (k: CourseNodeKind): number => tree.nodes.filter((n) => n.kind === k).length
  r.log(
    'info',
    `read "${course.name}": ${count('module')} modules, ${count('file')} files, ${count('assignment')} assignments, ` +
      `${count('discussion')} discussions, ${count('quiz')} quizzes, ${tree.nodes.length} nodes in all`
  )
  return tree
}

/**
 * The content address of a file node is kept in `altUrls[0]` (private convention of this
 * connector): for a table-of-contents file it is the stored file (`/content/…`), for an upload
 * folder attachment it is the attachments API address (`file:att-{folder}-{file}`). Both are on the
 * course's own origin; anything else is refused.
 */
function contentAddress(tree: CourseTree, node: CourseNode): string | null {
  const where = d2lCourseFromUrl(tree.courseUrl)
  const raw = node.altUrls?.[0]
  if (!where || !raw) return null
  try {
    const u = new URL(raw)
    if (u.origin !== where.origin) return null
    if (node.id.startsWith('file:att-')) {
      return /^\/d2l\/api\/le\/[^/]+\/\d+\/dropbox\/folders\/\d+\/attachments\/[^/]+$/.test(u.pathname) ? u.toString() : null
    }
    return u.toString()
  } catch {
    return null
  }
}

async function readItem(tree: CourseTree, node: CourseNode, ctx: CourseSourceContext): Promise<CourseItemContent | null> {
  if (node.kind !== 'file' || ctx.signal.aborted) return null
  const url = contentAddress(tree, node)
  if (!url) return null
  const r = makeReader(ctx)
  try {
    const { res } = await r.get(url)
    if (!res.ok || !res.bytes) {
      r.log('warn', `file "${node.title}" not fetched (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return null
    }
    const doc = await ctx.readDocument(res.bytes, node.fileName || res.mime || node.title, { signal: ctx.signal, baseUrl: url })
    if (ctx.signal.aborted) return null
    return { nodeId: node.id, doc }
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `file "${node.title}" read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// What is due, with the student's own state (listDue)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One entry of the content tool's per-student list (`content/myItems/`). Only the fields read;
 * `ItemType` / `ActivityType` / `CompletionType` are numbers whose meaning is not verified, so they
 * are never used: the kind of an item comes from the tree.
 */
export interface D2lScheduledItem {
  ItemId?: number | string
  ItemName?: string
  ItemType?: number
  ItemUrl?: string | null
  DateCompleted?: string | null
  StartDate?: string | null
  DueDate?: string | null
  EndDate?: string | null
  CompletionType?: number
  ActivityType?: number
  IsExempt?: boolean
}

/** The content topic id an address names (`/d2l/le/content/{ou}/viewContent/{topic}/View`), or ''. */
function viewContentTopicId(url: string | undefined, origin: string, ou: string): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    if (u.origin !== origin) return ''
    const m = /^\/d2l\/le\/content\/(\d+)\/viewcontent\/(\d+)\/view\/?$/i.exec(u.pathname)
    return m && m[1] === ou ? m[2] : ''
  } catch {
    return ''
  }
}

function addressSpecificity(u: string | undefined): number {
  try {
    return u ? [...new URL(u).searchParams.keys()].length : -1
  } catch {
    return -1
  }
}

/**
 * Joins the per-student list to the course's activities (pure). An entry belongs to an activity
 * when its address opens the same item (the contract's "same item" rule over the activity's
 * addresses; the most specific wins), or — only when its address names no item of the tree at all —
 * when its id is the content topic the activity was linked from. One entry per activity, first wins.
 *
 *  - `DateCompleted` set → done; `IsExempt` → exempt; otherwise the entry says the item is open.
 *  - `EndDate` → `closesAt`; in the past → can no longer be handed in. No end date → still taken.
 *  - `DueDate` dates an activity whose own data gives no date (the tree's date wins otherwise).
 *  - An activity with no entry keeps an unknown state (`done` absent): not done, not known open.
 */
export function applyD2lScheduledItems(
  items: CourseDueItem[],
  entries: unknown[],
  tree: CourseTree,
  nowMs = Date.now()
): { items: CourseDueItem[]; joined: number; unmatched: number } {
  const where = d2lCourseFromUrl(tree.courseUrl)
  if (!where) return { items, joined: 0, unmatched: entries.length }
  const { origin, ou } = where
  const out = items.map((i) => ({ ...i }))
  const taken = new Set<number>()
  const topicOf = out.map((i) => [i.url, ...(i.altUrls ?? [])].map((a) => viewContentTopicId(a, origin, ou)).find(Boolean) || '')
  const treeAddresses = tree.nodes.flatMap((n) => [n.url, ...(n.altUrls ?? [])]).filter((a): a is string => Boolean(a))
  let joined = 0
  let unmatched = 0
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const e = raw as D2lScheduledItem
    let entryUrl = ''
    const rawUrl = str(e.ItemUrl)
    if (rawUrl && !/^(javascript|mailto|data):/i.test(rawUrl)) {
      try {
        const u = new URL(rawUrl, `${origin}/`)
        if (u.protocol === 'http:' || u.protocol === 'https:') entryUrl = u.toString()
      } catch {
        entryUrl = ''
      }
    }
    let best = -1
    let bestSpec = -1
    if (entryUrl) {
      out.forEach((item, idx) => {
        if (taken.has(idx)) return
        for (const a of [item.url, ...(item.altUrls ?? [])]) {
          if (!isSameItemAddress(a, entryUrl)) continue
          const spec = addressSpecificity(a)
          if (spec > bestSpec) {
            best = idx
            bestSpec = spec
          }
        }
      })
    }
    if (best < 0) {
      const namesTreeItem = entryUrl ? treeAddresses.some((a) => isSameItemAddress(a, entryUrl)) : false
      const itemId = idOf(e.ItemId)
      if (!namesTreeItem && itemId) {
        const idx = topicOf.findIndex((t, i) => t === itemId && !taken.has(i))
        if (idx >= 0) best = idx
      }
    }
    if (best < 0) {
      unmatched++
      continue
    }
    taken.add(best)
    joined++
    const item = out[best]
    item.stateFrom = D2L_SOURCE_ID
    item.done = Boolean(isoDate(e.DateCompleted))
    if (e.IsExempt === true) item.exempt = true
    const closes = isoDate(e.EndDate)
    if (closes) item.closesAt = closes
    item.canSubmit = closes ? Date.parse(closes) > nowMs : true
    if (!item.dueAt) {
      const due = isoDate(e.DueDate)
      if (due) item.dueAt = due
    }
  }
  return { items: out, joined, unmatched }
}

/**
 * A second record of the student, for checks only (`CourseSource.dueEvidence`): the student's own
 * grade entries, joined to quizzes and upload folders by their grade item.
 *   GET …/quizzes/ (+ `Next` pages), …/dropbox/folders/, …/grades/values/myGradeValues/
 */
async function dueEvidence(
  course: { name: string; courseUrl: string },
  ctx: CourseSourceContext,
  items: CourseDueItem[]
): Promise<{ known: string[]; withResult: string[] } | null> {
  const where = d2lCourseFromUrl(course.courseUrl)
  if (!where || ctx.signal.aborted) return null
  const r = makeReader(ctx)
  try {
    const version = await discoverVersion(where.origin, r)
    const base = apiBase(where.origin, version, where.ou)
    const [quizzes, folders, grades] = await Promise.all([
      readObjectPages<{ QuizId?: number | string; GradeItemId?: number | string | null }>(`${base}/quizzes/`, 'quizzes', where.origin, r),
      readList<{ Id?: number | string; GradeItemId?: number | string | null }>(`${base}/dropbox/folders/`, 'upload folders', r, asArray),
      readList<{ GradeObjectIdentifier?: number | string }>(`${base}/grades/values/myGradeValues/`, 'own grade entries', r, asArray)
    ])
    if (ctx.signal.aborted) return null
    const graded = new Set(grades.map((g) => idOf(g?.GradeObjectIdentifier)).filter(Boolean))
    const gradeItemOf = new Map<string, string>()
    for (const q of quizzes ?? []) if (idOf(q?.QuizId) && idOf(q?.GradeItemId)) gradeItemOf.set(`quiz:${idOf(q.QuizId)}`, idOf(q.GradeItemId))
    for (const f of folders) if (idOf(f?.Id) && idOf(f?.GradeItemId)) gradeItemOf.set(`assignment:${idOf(f.Id)}`, idOf(f.GradeItemId))
    const known = items.filter((i) => gradeItemOf.has(i.id)).map((i) => i.id)
    return { known, withResult: known.filter((id) => graded.has(gradeItemOf.get(id) || '')) }
  } catch {
    return null
  }
}

/** How far back an upload folder of unknown state is still asked about (older ones stay unknown). */
export const D2L_OWN_HAND_IN_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000
/** Most upload folders asked about in one due list. */
const D2L_OWN_HAND_IN_MAX = 12

/** The student's own hand-ins in one upload folder: true / false, or null when the answer is not readable. */
export function d2lHandedIn(json: unknown): boolean | null {
  if (!Array.isArray(json)) return null
  return json.some((e) => {
    if (!e || typeof e !== 'object') return false
    const o = e as { Submissions?: unknown; CompletionDate?: unknown }
    return (Array.isArray(o.Submissions) && o.Submissions.length > 0) || Boolean(isoDate(o.CompletionDate))
  })
}

/** The upload folder an item's addresses open (`d2lFolderUrl`), or '': an item's id can be a content topic's. */
function uploadFolderIdOf(item: CourseDueItem): string {
  for (const a of [item.url, ...(item.altUrls ?? [])]) {
    try {
      const u = new URL(a || '')
      const id = u.pathname.toLowerCase().endsWith('/dropbox/user/folder_submit_files.d2l') ? idOf(u.searchParams.get('db')) : ''
      if (/^\d+$/.test(id)) return id
    } catch {
      /* not an address */
    }
  }
  return ''
}

/**
 * Upload folders due from 30 days ago onward that the per-student list does not show as done: the
 * folder's own record of the student's hand-ins settles them. The list's completion record can lag
 * a hand-in (D-2), so a folder it shows as open is asked too, and a hand-in there wins. A folder it
 * says nothing about: handed in → done; nothing handed in → open, and the folder's end date says
 * whether it is still taken. Folders it says nothing about come first. Changes `items` in place.
 *   GET …/dropbox/folders/{id}/submissions/mysubmissions/ , …/dropbox/folders/{id}
 */
async function settleUploadFolders(items: CourseDueItem[], base: string, r: Reader, ctx: CourseSourceContext, nowMs = Date.now()): Promise<void> {
  const candidates = items
    .filter((i) => i.kind === 'assignment' && i.done !== true && !i.exempt && uploadFolderIdOf(i))
    .filter((i) => i.dueAt && Date.parse(i.dueAt) >= nowMs - D2L_OWN_HAND_IN_LOOKBACK_MS)
  const asked = [...candidates.filter((i) => i.done === undefined), ...candidates.filter((i) => i.done === false)].slice(0, D2L_OWN_HAND_IN_MAX)
  let handedIn = 0
  let lagging = 0
  let open = 0
  let unread = 0
  let unreadStatus = 0
  for (const item of asked) {
    if (ctx.signal.aborted) return
    const listedOpen = item.done === false
    const folder = `${base}/dropbox/folders/${uploadFolderIdOf(item)}`
    const got = await r.get(`${folder}/submissions/mysubmissions/`)
    const own = d2lHandedIn(got.json)
    if (own === null) {
      unread++
      unreadStatus = got.res.status
      continue
    }
    if (own) {
      item.stateFrom = D2L_SOURCE_ID
      item.done = true
      handedIn++
      if (listedOpen) lagging++
      continue
    }
    open++
    if (listedOpen) continue // the per-student list already gave its end date
    item.stateFrom = D2L_SOURCE_ID
    item.done = false
    const f = (await r.get(folder)).json as { Availability?: { EndDate?: unknown } | null } | undefined
    if (!f || typeof f !== 'object' || Array.isArray(f)) continue // still taken or not: not known
    const closes = isoDate(f.Availability?.EndDate)
    if (closes) item.closesAt = closes
    item.canSubmit = closes ? Date.parse(closes) > nowMs : true
  }
  if (asked.length > 0) {
    const lag = lagging ? ` (${lagging} the completion list still showed open)` : ''
    r.log('info', `own hand-ins asked for ${asked.length} upload folder(s): ${handedIn} handed in${lag}, ${open} not, ${unread} not readable${unread ? ` (status ${unreadStatus})` : ''}`)
  }
}

/** Longest instructor comment kept with a grade (the same bound Canvas comments get). */
const D2L_MAX_FEEDBACK_CHARS = 600

/** One entry of `GET …/grades/values/myGradeValues/`: the student's own value for a grade item. */
export interface D2lMyGradeValue {
  GradeObjectIdentifier?: number | string
  GradeObjectName?: string | null
  PointsNumerator?: number | null
  PointsDenominator?: number | null
  /** What the instructor wrote for the student (`PrivateComments` is the instructor's own and is never read). */
  Comments?: D2lRichText | null
  LastModified?: string | null
}

const gradeTitleKey = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Lays the student's own grade values over the due items: a value with points on both sides is the
 * item's `result`, with the instructor's comment when there is one. An item is joined by its grade
 * item (`gradeItemOf`: quiz and upload folder ids to grade item ids), else by the grade item's
 * name when exactly one value carries it. A value with no points (pass/fail, text, not yet graded)
 * is not a result. Pure; returns new items.
 */
export function applyD2lGradeValues(items: CourseDueItem[], values: D2lMyGradeValue[], gradeItemOf: ReadonlyMap<string, string>): CourseDueItem[] {
  const byId = new Map<string, D2lMyGradeValue>()
  const nameCount = new Map<string, number>()
  for (const v of values) {
    if (!v || typeof v !== 'object') continue
    const id = idOf(v.GradeObjectIdentifier)
    if (id && !byId.has(id)) byId.set(id, v)
    const n = gradeTitleKey(str(v.GradeObjectName))
    if (n) nameCount.set(n, (nameCount.get(n) ?? 0) + 1)
  }
  const byName = new Map<string, D2lMyGradeValue>()
  for (const v of byId.values()) {
    const n = gradeTitleKey(str(v.GradeObjectName))
    if (n && nameCount.get(n) === 1) byName.set(n, v)
  }
  return items.map((item) => {
    const linked = gradeItemOf.get(item.id)
    const v = (linked ? byId.get(linked) : undefined) ?? byName.get(gradeTitleKey(item.title))
    const earned = v?.PointsNumerator
    const possible = v?.PointsDenominator
    if (!v || typeof earned !== 'number' || typeof possible !== 'number' || !Number.isFinite(earned) || !Number.isFinite(possible) || earned < 0 || possible <= 0) return item
    const gradedAt = isoDate(v.LastModified)
    const text = richText(v.Comments).replace(/\s+/g, ' ').trim()
    const feedback = text.length > D2L_MAX_FEEDBACK_CHARS ? `${text.slice(0, D2L_MAX_FEEDBACK_CHARS).trimEnd()}…` : text
    return { ...item, result: { earned, possible, ...(gradedAt ? { gradedAt } : {}), ...(feedback ? { feedback } : {}) } }
  })
}

/**
 * The student's own grades for the due items, read only:
 *   GET …/grades/values/myGradeValues/, …/quizzes/ (+ `Next` pages), …/dropbox/folders/
 * Returns the items unchanged when the grade list is not readable (a 403 when the course hides
 * grades from students is the usual reason).
 */
async function readGradeResults(items: CourseDueItem[], base: string, origin: string, r: Reader): Promise<CourseDueItem[]> {
  const values = await readList<D2lMyGradeValue>(`${base}/grades/values/myGradeValues/`, 'own grade entries', r, asArray)
  if (values.length === 0) return items
  const [quizzes, folders] = await Promise.all([
    readObjectPages<{ QuizId?: number | string; GradeItemId?: number | string | null }>(`${base}/quizzes/`, 'quizzes', origin, r),
    readList<{ Id?: number | string; GradeItemId?: number | string | null }>(`${base}/dropbox/folders/`, 'upload folders', r, asArray)
  ])
  const gradeItemOf = new Map<string, string>()
  for (const q of quizzes ?? []) if (idOf(q?.QuizId) && idOf(q?.GradeItemId)) gradeItemOf.set(`quiz:${idOf(q.QuizId)}`, idOf(q.GradeItemId))
  for (const f of folders) if (idOf(f?.Id) && idOf(f?.GradeItemId)) gradeItemOf.set(`assignment:${idOf(f.Id)}`, idOf(f.GradeItemId))
  const out = applyD2lGradeValues(items, values, gradeItemOf)
  r.log('info', `own grades: ${out.filter((i) => i.result).length} of ${values.length} grade entries joined to due items`)
  return out
}

async function listDue(course: { name: string; courseUrl: string }, ctx: CourseSourceContext, given?: CourseTree): Promise<CourseDueItem[] | null> {
  const where = d2lCourseFromUrl(given?.courseUrl || course.courseUrl)
  if (!where || ctx.signal.aborted) return null
  const r = makeReader(ctx)
  try {
    const version = await discoverVersion(where.origin, r)
    const tree = given ?? (await readCourseTree(course, where, version, r, ctx))
    if (!tree || ctx.signal.aborted) return null
    const activities = dueItemsFromTree(tree, { includeUndated: true })
    const entries = await readObjectPages<unknown>(`${apiBase(where.origin, version, where.ou)}/content/myItems/`, 'per-student items', where.origin, r)
    if (ctx.signal.aborted) return null
    if (!entries) return activities.filter((i) => i.dueAt) // no information: dates only
    const { items, joined, unmatched } = applyD2lScheduledItems(activities, entries, tree)
    r.log('info', `due list "${course.name}": ${items.filter((i) => i.dueAt).length} dated activities, state for ${joined} (${unmatched} per-student entries matched none)`)
    const base = apiBase(where.origin, version, where.ou)
    await settleUploadFolders(items, base, r, ctx)
    if (ctx.signal.aborted) return null
    return (await readGradeResults(items, base, where.origin, r)).filter((i) => i.dueAt)
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `due list failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

export const d2lCourseSource: CourseSource = {
  id: D2L_SOURCE_ID,
  canServe: (courseUrl: string) => d2lCourseFromUrl(courseUrl) !== null,
  listCourse,
  readItem,
  listDue,
  dueEvidence
}
