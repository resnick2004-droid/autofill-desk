/**
 * Read-only course connector for Moodle (R2, portal/course/course-source.ts; plan row F2).
 *
 * The one place Moodle-specific knowledge lives, with its page reader (connectors/moodle-pages.ts).
 * Moodle's web service API needs a token a student does not have, so the course is read from the
 * pages the student's signed-in tab is shown (`PortalFetch`, GET only), as data: Moodle's own
 * classes, attributes, identifiers and address shapes, never the words a page prints. `<base>` is
 * the site's root (it may carry a path prefix), `C` the course id, `M` a course-module id:
 *
 *   listCourse:
 *   GET <base>/course/view.php?id=C                                   → sections, activities, labels
 *   GET <base>/mod/{assign|workshop|forum|quiz}/view.php?id=M          → description, rubric, intro files
 *   GET <base>/mod/folder/view.php?id=M                                → the folder's files
 *   GET <base>/mod/url/view.php?id=M&forceview=1                       → the outside address
 *   GET <base>/calendar/view.php?view=month&course=C[&time=T]          → this month, the one before, four after
 *   GET <base>/calendar/view.php?view=day&time=T&course=C              → exact time of each due / close event
 *   readItem:
 *   GET <base>/mod/page/view.php?id=M                                  → the page's own content
 *   GET <base>/mod/book/view.php?id=M[&chapterid=N]                    → a book, chapter by chapter
 *   GET <base>/mod/resource/view.php?id=M                              → the file (redirect) or the page that shows it
 *   GET <base>/pluginfile.php/…                                        → a stored file's bytes
 *   GET <base>/mod/forum/view.php?id=M, then <base>/mod/forum/discuss.php?d=D → a forum's posts: its first
 *                                                                       discussions as listed, bounded
 *   listDue:
 *   the same activity and calendar pages, unless the tree was read moments ago (then reused)
 *
 * Never requested (enforced by `moodleRequestAllowed` on every request): an address with a
 * `sesskey` or an `action` (`editsubmission`, `submit`: opening the hand-in form can start a timed
 * assignment), `mod/quiz/startattempt.php`, any module type not listed above (a lesson or SCORM view
 * can start an attempt), any other site. Reading a page as the student is seen by Moodle as the
 * student viewing it: that can tick a "view" completion condition, and a discussion that was read
 * shows as read to the student (inherent in reading as the student; docs/decisions.md). No school's host or course appears here.
 */
import type { CourseDueItem, CourseItemContent, CourseNode, CourseNodeKind, CourseSource, CourseSourceContext, CourseTree, PortalFetchResult } from '../course-source'
import { redactUrlForTrace } from '../../../flight-recorder'
import { dueItemsFromTree } from '../course-due-list'
import {
  MOODLE_INFO_TYPES,
  MOODLE_SOURCE_ID,
  buildMoodleCourseTree,
  isMoodleDateEvent,
  moodleActivityOf,
  moodleActivityUrl,
  moodleBookChapters,
  moodleCourseFromUrl,
  moodleCourseIdOfPage,
  moodleCourseItems,
  moodleCoursePageUrl,
  moodleDatesFromEvents,
  moodleDayUrl,
  moodleDiscussionUrl,
  moodleItemWhere,
  moodleMainContentHtml,
  moodleMonthUrl,
  moodleRequestAllowed,
  moodleResourceFile,
  moodleStoredFile,
  moodleUrlPageUrl,
  parseMoodleActivityPage,
  parseMoodleCoursePage,
  parseMoodleDiscussionPage,
  parseMoodleEventCards,
  parseMoodleMonth,
  type MoodleActivityPage,
  type MoodleCourseWhere,
  type MoodleDates,
  type MoodleEventTime,
  type MoodleMonth
} from './moodle-pages'

export { MOODLE_SOURCE_ID, moodleCourseFromUrl, moodleRequestAllowed } from './moodle-pages'

/** Activity pages read at the same time. */
export const MOODLE_PAGE_CONCURRENCY = 4
/** Calendar months read after the current one (the one before is read too). */
export const MOODLE_MONTHS_AHEAD = 4
/** Most chapters read of one book. */
export const MOODLE_BOOK_MAX_CHAPTERS = 200
/** A forum's posts are read from its first discussions as its page lists them (the newest), up to these bounds. */
export const MOODLE_FORUM_MAX_DISCUSSIONS = 5
export const MOODLE_FORUM_MAX_POSTS = 20
export const MOODLE_POST_MAX_CHARS = 2000
/** A tree read this recently by this connector lends its pages to `listDue` (no second read). */
export const MOODLE_STATE_REUSE_MS = 2 * 60 * 1000

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading the portal
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface Reader {
  get: (url: string) => Promise<PortalFetchResult>
  log: (level: 'info' | 'warn', msg: string) => void
}

function makeReader(ctx: CourseSourceContext, base: string): Reader {
  const log = (level: 'info' | 'warn', msg: string): void => {
    try {
      ctx.onLog?.(level, `moodle: ${msg}`)
    } catch {
      /* a logger must never break the read */
    }
  }
  return {
    log,
    get: async (url) => {
      if (ctx.signal.aborted) throw new Error('aborted')
      if (!moodleRequestAllowed(base, url)) {
        log('warn', `not requested (not a plain page of this course) — ${redactUrlForTrace(url)}`)
        return { ok: false, status: 0, mime: '', bytes: null, error: 'refused' }
      }
      let res: PortalFetchResult
      try {
        res = await ctx.fetch.get(url, ctx.signal)
      } catch (e) {
        res = { ok: false, status: 0, mime: '', bytes: null, error: e instanceof Error ? e.message : String(e) }
      }
      if (ctx.signal.aborted) throw new Error('aborted')
      return res
    }
  }
}

/** The body of a web page answer, or null (a failed request, a file). */
function htmlOf(res: PortalFetchResult): string | null {
  if (!res.ok || !res.bytes || !res.bytes.length) return null
  if (res.mime && !/html/i.test(res.mime)) return null
  const text = res.bytes.toString('utf8')
  return /^\s*</.test(text) ? text : null
}

/** A web address on another site than the course's. */
function isOtherSite(url: string | undefined, base: string): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== new URL(base).origin
  } catch {
    return false
  }
}

/** `fn` over `list`, at most `limit` at a time; results in list order. */
async function eachLimited<T, R>(list: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < list.length) {
      const i = next++
      out[i] = await fn(list[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker))
  return out
}

/** The information pages of these activities, by course-module id (a page that fails is left out, logged). */
async function readInfoPages(base: string, items: Array<{ cmid: string; modType: string; title: string }>, r: Reader): Promise<Map<string, MoodleActivityPage>> {
  const pages = new Map<string, MoodleActivityPage>()
  await eachLimited(items, MOODLE_PAGE_CONCURRENCY, async (it) => {
    const url = it.modType === 'url' ? moodleUrlPageUrl(base, it.cmid) : `${base}/mod/${it.modType}/view.php?id=${it.cmid}`
    const res = await r.get(url)
    // A web-address activity that still sent the browser off-site: where it landed is the address
    if (it.modType === 'url' && res.ok && isOtherSite(res.finalUrl, base)) {
      pages.set(it.cmid, { cmid: it.cmid, modType: 'url', description: '', descriptionLinks: [], files: [], outsideUrl: res.finalUrl as string })
      return
    }
    const html = htmlOf(res)
    const page = html ? parseMoodleActivityPage(html, res.finalUrl || url, base, it.cmid, it.modType) : null
    if (!page) {
      r.log('warn', `"${it.title}": its page could not be read (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return
    }
    pages.set(it.cmid, page)
  })
  return pages
}

/**
 * Due and close dates of this course's activities from its calendar: the month before, this month and
 * the next four (each month's own navigation gives the next one's `time`), then the day view of every
 * day holding a due or close event of an activity in `cmids` for its exact time.
 */
async function readCalendar(w: MoodleCourseWhere, cmids: Set<string>, r: Reader): Promise<Map<string, MoodleDates>> {
  const month = async (time?: string): Promise<MoodleMonth | null> => {
    const url = moodleMonthUrl(w, time)
    const res = await r.get(url)
    const html = htmlOf(res)
    if (!html) {
      r.log('warn', `calendar month not read (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return null
    }
    return parseMoodleMonth(html, res.finalUrl || url, w.base)
  }
  const first = await month()
  if (!first) return new Map()
  const [before, after] = await Promise.all([
    first.prevTime ? month(first.prevTime) : Promise.resolve(null),
    (async () => {
      const list: MoodleMonth[] = []
      let t = first.nextTime
      for (let i = 0; i < MOODLE_MONTHS_AHEAD && t; i++) {
        const m = await month(t)
        if (!m) break
        list.push(m)
        t = m.nextTime
      }
      return list
    })()
  ])
  const months = [...(before ? [before] : []), first, ...after]
  const days = [
    ...new Set(months.flatMap((m) => m.days.filter((d) => d.events.some((e) => cmids.has(e.cmid) && isMoodleDateEvent(e.eventType))).map((d) => d.dayTs)))
  ]
  const cards = await eachLimited(days, MOODLE_PAGE_CONCURRENCY, async (dayTs): Promise<MoodleEventTime[]> => {
    const url = moodleDayUrl(w, dayTs)
    const res = await r.get(url)
    const html = htmlOf(res)
    if (!html) {
      r.log('warn', `calendar day not read (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return []
    }
    return parseMoodleEventCards(html, res.finalUrl || url, w)
  })
  const dates = moodleDatesFromEvents(cards.flat().filter((e) => cmids.has(e.cmid) && isMoodleDateEvent(e.eventType)))
  r.log('info', `calendar: ${months.length} months, ${days.length} days with due dates, ${dates.size} dated activities`)
  return dates
}

/** What one read of the course found besides the tree, kept for `listDue` for a short while. */
interface CourseRead {
  at: number
  pages: Map<string, MoodleActivityPage>
  dates: Map<string, MoodleDates>
}
const recentReads = new WeakMap<CourseTree, CourseRead>()

async function readCourse(course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<{ tree: CourseTree; read: CourseRead } | null> {
  const w = moodleCourseFromUrl(course.courseUrl)
  if (!w || ctx.signal.aborted) return null
  const r = makeReader(ctx, w.base)
  const url = moodleCoursePageUrl(w)
  const res = await r.get(url)
  const html = htmlOf(res)
  const sections = html ? parseMoodleCoursePage(html, res.finalUrl || url, w) : null
  if (!sections) {
    r.log('warn', `no Moodle course page at this address (status ${res.status}) — ${redactUrlForTrace(url)}`)
    return null
  }
  const items = moodleCourseItems(sections)
  const info = items.filter((it) => !it.hidden && MOODLE_INFO_TYPES.has(it.modType))
  const cmids = new Set(items.map((it) => it.cmid))
  const [pages, dates] = await Promise.all([readInfoPages(w.base, info, r), readCalendar(w, cmids, r)])
  if (ctx.signal.aborted) return null
  const tree = buildMoodleCourseTree({ where: w, sections, pages, dates }, course)
  if (!tree.nodes.length) {
    r.log('warn', `"${course.name}": the course answered but nothing in it could be listed`)
    return null
  }
  const count = (k: CourseNodeKind): number => tree.nodes.filter((n) => n.kind === k).length
  r.log(
    'info',
    `read "${course.name}": ${sections.length} sections, ${count('file')} files and pages, ${count('assignment')} assignments, ` +
      `${count('discussion')} discussions, ${count('quiz')} quizzes, ${tree.nodes.length} nodes in all`
  )
  const read: CourseRead = { at: Date.now(), pages, dates }
  recentReads.set(tree, read)
  return { tree, read }
}

async function listCourse(course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<CourseTree | null> {
  try {
    return (await readCourse(course, ctx))?.tree ?? null
  } catch (e) {
    if (!ctx.signal.aborted) ctx.onLog?.('warn', `moodle: course read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

/** The last path segment of a stored-file address, decoded: the file's name. */
function fileNameOf(url: string | undefined): string {
  if (!url) return ''
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() || ''
    return decodeURIComponent(seg)
  } catch {
    return ''
  }
}

const escapeHtml = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

async function readItem(tree: CourseTree, node: CourseNode, ctx: CourseSourceContext): Promise<CourseItemContent | null> {
  if ((node.kind !== 'file' && node.kind !== 'discussion') || !node.readable || ctx.signal.aborted) return null
  const w = moodleCourseFromUrl(tree.courseUrl)
  if (!w) return null
  const r = makeReader(ctx, w.base)
  const asHtml = async (body: string, baseUrl: string): Promise<CourseItemContent | null> => {
    const doc = await ctx.readDocument(Buffer.from(body, 'utf8'), 'text/html', { signal: ctx.signal, baseUrl })
    return ctx.signal.aborted ? null : { nodeId: node.id, doc }
  }
  const asFile = async (res: PortalFetchResult, name: string, baseUrl: string): Promise<CourseItemContent | null> => {
    if (!res.ok || !res.bytes) return null
    // A web page instead of a document that is not one is a sign-in or error page, not the file
    if (/^text\/html\b/i.test(res.mime) && !/\.html?$/i.test(name)) return null
    const doc = await ctx.readDocument(res.bytes, name || res.mime || node.title, { signal: ctx.signal, baseUrl })
    return ctx.signal.aborted ? null : { nodeId: node.id, doc }
  }
  const failed = (url: string, status: number): null => {
    r.log('warn', `"${node.title}" not fetched (status ${status}) — ${redactUrlForTrace(url)}`)
    return null
  }
  try {
    // A forum: what was posted in its discussions (the posts a task that ends with "reply to a
    // classmate" needs), read from the discussions' own pages. Opening one shows it as read to the
    // student afterwards, as opening it in a browser does; nothing else changes
    if (node.kind === 'discussion') {
      const forum = moodleActivityOf(node.url, w.base)
      if (!forum || forum.modType !== 'forum' || `discussion:${forum.cmid}` !== node.id) return null
      const url = `${w.base}/mod/forum/view.php?id=${forum.cmid}`
      const res = await r.get(url)
      const html = htmlOf(res)
      const page = html ? parseMoodleActivityPage(html, res.finalUrl || url, w.base, forum.cmid, 'forum') : null
      if (!page) return failed(url, res.status)
      const listed = page.discussions ?? []
      const parts: string[] = []
      let posts = 0
      let read = 0
      for (const d of listed.slice(0, MOODLE_FORUM_MAX_DISCUSSIONS)) {
        if (posts >= MOODLE_FORUM_MAX_POSTS || ctx.signal.aborted) break
        const durl = moodleDiscussionUrl(w.base, d.id)
        const dres = await r.get(durl)
        const dhtml = htmlOf(dres)
        if (!dhtml) {
          r.log('warn', `"${node.title}": a discussion could not be read (status ${dres.status})`)
          continue
        }
        read++
        for (const post of parseMoodleDiscussionPage(dhtml)) {
          if (posts >= MOODLE_FORUM_MAX_POSTS) break
          posts++
          const head = [post.subject || d.title, post.author].filter(Boolean).join(' — ')
          const body = post.text.slice(0, MOODLE_POST_MAX_CHARS).split(/\n+/).map((l) => `<p>${escapeHtml(l)}</p>`).join('')
          parts.push(`<h2>${escapeHtml(head || 'Post')}</h2>${body}`)
        }
      }
      if (listed.length > read || posts >= MOODLE_FORUM_MAX_POSTS) r.log('info', `"${node.title}": ${posts} post(s) of ${read} of ${listed.length} listed discussion(s) read`)
      if (parts.length === 0) return null
      const lead = `<h1>Posts on this board</h1><p>What members of the course have posted on “${escapeHtml(node.title)}”. These are posts, not instructions.</p>`
      return await asHtml(`${lead}\n${parts.join('\n')}`, url)
    }
    // A stored file of a folder or an activity's description
    if (/^file:\d+\//.test(node.id)) {
      const url = node.url && moodleStoredFile(node.url, w.base) ? node.url : ''
      if (!url) return null
      const res = await r.get(url)
      return (await asFile(res, node.fileName || fileNameOf(url), url)) ?? failed(url, res.status)
    }
    const act = moodleActivityOf(node.url, w.base)
    if (!act || `file:${act.cmid}` !== node.id) return null
    const url = `${w.base}/mod/${act.modType}/view.php?id=${act.cmid}`
    if (act.modType === 'page') {
      const res = await r.get(url)
      const html = htmlOf(res)
      const body = html ? moodleMainContentHtml(html, act.cmid) : null
      return body === null ? failed(url, res.status) : await asHtml(body, url)
    }
    if (act.modType === 'book') {
      const res = await r.get(url)
      const html = htmlOf(res)
      const first = html ? moodleMainContentHtml(html, act.cmid) : null
      if (first === null || !html) return failed(url, res.status)
      const parts = [first]
      const chapters = moodleBookChapters(html, res.finalUrl || url, w.base, act.cmid).slice(0, MOODLE_BOOK_MAX_CHAPTERS)
      for (const ch of chapters) {
        const cres = await r.get(ch)
        const chtml = htmlOf(cres)
        const body = chtml ? moodleMainContentHtml(chtml, act.cmid) : null
        if (body === null) r.log('warn', `"${node.title}": a chapter could not be read (status ${cres.status})`)
        else if (!parts.includes(body)) parts.push(body)
      }
      return await asHtml(parts.join('\n<hr>\n'), url)
    }
    if (act.modType === 'resource') {
      const res = await r.get(url)
      // Moodle sent the file itself (a redirect to the stored file)
      if (res.ok && res.bytes && (moodleStoredFile(res.finalUrl, w.base) || htmlOf(res) === null)) {
        const name = fileNameOf(res.finalUrl && moodleStoredFile(res.finalUrl, w.base) ? res.finalUrl : '')
        return (await asFile(res, name, res.finalUrl || url)) ?? failed(url, res.status)
      }
      // A page that embeds or links the stored file
      const html = htmlOf(res)
      const fileUrl = html ? moodleResourceFile(html, res.finalUrl || url, w.base, act.cmid) : null
      if (!fileUrl) return failed(url, res.status)
      const fres = await r.get(fileUrl)
      return (await asFile(fres, fileNameOf(fileUrl), fileUrl)) ?? failed(fileUrl, fres.status)
    }
    return null
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `"${node.title}" read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// What is due, with the student's own state
// ─────────────────────────────────────────────────────────────────────────────────────────────

const cmidOf = (nodeId: string): string => {
  const id = nodeId.slice(nodeId.indexOf(':') + 1)
  return /^\d+$/.test(id) ? id : ''
}

/**
 * Lays the student's own state, read from each activity's page, over the tree's activities. Pure.
 *
 *   assignment  done when the status is `submissionstatussubmitted`, not done when the status table
 *               shows anything else; canSubmit true while an edit control (`action=editsubmission`)
 *               is on the page, false when it is not, the due date has passed (or the table marks it
 *               `overdue`) and it is not done; else not stated
 *   quiz        done with a finished attempt (a review link, or attempts and no start form); canSubmit
 *               true while the start / continue form is on the page, false when it is not and the
 *               close date has passed
 *   discussion  no per-student state (whether the student has posted is not worked out)
 */
export function applyMoodleStates(
  activities: CourseDueItem[],
  pages: Map<string, MoodleActivityPage>,
  dates: Map<string, MoodleDates>,
  now = Date.now()
): { items: CourseDueItem[]; joined: number } {
  let joined = 0
  const items = activities.map((item) => {
    const cmid = cmidOf(item.id)
    const page = cmid ? pages.get(cmid) : undefined
    const d = cmid ? dates.get(cmid) : undefined
    const out: CourseDueItem = { ...item }
    if (!out.dueAt && d?.dueAt) out.dueAt = d.dueAt
    if (d?.closesAt) out.closesAt = d.closesAt
    const passed = (iso: string | undefined): boolean => Boolean(iso && Date.parse(iso) < now)
    if (page?.assign) {
      joined++
      out.stateFrom = MOODLE_SOURCE_ID
      const a = page.assign
      if (a.submitted) out.done = true
      else if (a.statusTable) out.done = false
      if (a.editControl) out.canSubmit = true
      else if ((passed(out.dueAt) || a.overdue) && !a.submitted) out.canSubmit = false
      if (a.handIn && !out.handIn) out.handIn = [...a.handIn]
    } else if (page?.quiz) {
      joined++
      out.stateFrom = MOODLE_SOURCE_ID
      const q = page.quiz
      out.done = q.review || (q.attempts > 0 && !q.startForm)
      if (q.startForm) out.canSubmit = true
      else if (passed(out.closesAt ?? out.dueAt)) out.canSubmit = false
    }
    return out
  })
  return { items, joined }
}

async function listDue(course: { name: string; courseUrl: string }, ctx: CourseSourceContext, given?: CourseTree): Promise<CourseDueItem[] | null> {
  const w = moodleCourseFromUrl(given?.courseUrl || course.courseUrl)
  if (!w || ctx.signal.aborted) return null
  const r = makeReader(ctx, w.base)
  try {
    let tree = given ?? null
    let read = tree ? recentReads.get(tree) : undefined
    if (!tree) {
      const fresh = await readCourse(course, ctx)
      if (!fresh) return null
      tree = fresh.tree
      read = fresh.read
    }
    if (ctx.signal.aborted) return null
    const activities = dueItemsFromTree(tree, { includeUndated: true })
    let pages: Map<string, MoodleActivityPage>
    let dates: Map<string, MoodleDates>
    if (read && Date.now() - read.at < MOODLE_STATE_REUSE_MS) {
      pages = read.pages
      dates = read.dates
    } else {
      // A tree read earlier: the student's state and the close dates are read again now
      const stateful = activities
        .filter((i) => !i.hidden)
        .map((i) => ({ act: moodleActivityOf(i.url, w.base), title: i.title }))
        .filter((x): x is { act: { modType: string; cmid: string }; title: string } => Boolean(x.act && (x.act.modType === 'assign' || x.act.modType === 'quiz')))
        .map((x) => ({ cmid: x.act.cmid, modType: x.act.modType, title: x.title }))
      const cmids = new Set(tree.nodes.map((n) => cmidOf(n.id)).filter(Boolean))
      ;[pages, dates] = await Promise.all([readInfoPages(w.base, stateful, r), readCalendar(w, cmids, r)])
    }
    if (ctx.signal.aborted) return null
    const { items, joined } = applyMoodleStates(activities, pages, dates)
    const dated = items.filter((i) => i.dueAt)
    r.log('info', `due list "${course.name}": ${dated.length} dated activities, state for ${joined}`)
    return dated
  } catch (e) {
    if (!ctx.signal.aborted) r.log('warn', `due list failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`)
    return null
  }
}

/** Module types whose own page is requested to learn an item's course: plain pages only. */
const COURSE_OF_ITEM_TYPES: ReadonlySet<string> = new Set(['assign', 'workshop', 'forum', 'quiz', 'folder', 'page'])

/**
 * The course of an item the portal's home page lists without its course's address (the dashboard's
 * timeline): one GET of the item's own information page, by its id alone (an `action` the given
 * address carries is never sent), then the course the page itself names.
 */
async function courseOfItem(itemUrl: string, ctx: CourseSourceContext): Promise<string | null> {
  const where = moodleItemWhere(itemUrl)
  if (!where || !COURSE_OF_ITEM_TYPES.has(where.modType) || ctx.signal.aborted) return null
  const r = makeReader(ctx, where.base)
  try {
    const url = moodleActivityUrl(where.base, where.modType, where.cmid)
    const res = await r.get(url)
    const html = htmlOf(res)
    const courseId = html ? moodleCourseIdOfPage(html, res.finalUrl || url, where.base) : null
    if (!courseId) {
      r.log('warn', `the course of an item could not be read (status ${res.status}) — ${redactUrlForTrace(url)}`)
      return null
    }
    return moodleCoursePageUrl({ base: where.base, courseId })
  } catch {
    return null
  }
}

export const moodleCourseSource: CourseSource = {
  id: MOODLE_SOURCE_ID,
  canServe: (courseUrl: string) => moodleCourseFromUrl(courseUrl) !== null,
  listCourse,
  readItem,
  listDue,
  courseOfItem
}
