/**
 * Moodle's own pages read as data, for the Moodle course connector (connectors/moodle.ts). Pure: no
 * requests, no clock except where a caller passes one. Every decision is made from Moodle's own
 * structure — element classes and attributes (`data-for="cmitem"`, `modtype_<type>`,
 * `submissionstatussubmitted`, `data-event-eventtype`), address shapes (`/mod/<type>/view.php?id=`,
 * `/pluginfile.php/`) and the page's `<body>` classes (`course-<id>`, `cmid-<id>`) — never from the
 * words a page prints, so a course in any language reads the same. Pages are parsed with
 * node-html-parser; plain text of a fragment comes from the connectors' shared converter.
 *
 * Verified against pages of a Moodle 5.0 site saved signed in as a student. Shapes added from
 * knowledge of older versions (3.x / 4.0) are marked "unverified" where they are read.
 */
import { parse, type HTMLElement } from 'node-html-parser'
import type { CourseHandIn, CourseLink, CourseNode, CourseNodeKind, CourseTree } from '../course-source'
import { handInList } from '../hand-in'
import { htmlToPlainText, isMediaFileName } from './d2l'

export const MOODLE_SOURCE_ID = 'moodle'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Addresses
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Where a course lives: the site's root (`<origin><path prefix>`, no trailing slash) and the course id. */
export interface MoodleCourseWhere {
  base: string
  courseId: string
}

const COURSE_PATH = '/course/view.php'

/**
 * The site root and course id of a course page address: `<base>/course/view.php?id=<n>`, where
 * `<base>` may carry a path prefix (`https://school.edu/moodle`). Nothing else: a section page
 * (`/course/section.php?id=`) carries a section id, not a course id.
 */
export function moodleCourseFromUrl(courseUrl: string): MoodleCourseWhere | null {
  let u: URL
  try {
    u = new URL(courseUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (!u.pathname.endsWith(COURSE_PATH)) return null
  const id = u.searchParams.get('id')
  if (!id || !/^\d+$/.test(id)) return null
  return { base: `${u.origin}${u.pathname.slice(0, -COURSE_PATH.length)}`, courseId: id }
}

export const moodleCoursePageUrl = (w: MoodleCourseWhere): string => `${w.base}${COURSE_PATH}?id=${w.courseId}`

export const moodleActivityUrl = (base: string, modType: string, cmid: string): string => `${base}/mod/${modType}/view.php?id=${cmid}`

/**
 * A web-address activity's own page without its redirect to the outside site (`forceview=1`, from
 * knowledge of mod/url/view.php: with it the page prints the address instead of sending the browser
 * there).
 */
export const moodleUrlPageUrl = (base: string, cmid: string): string => `${base}/mod/url/view.php?id=${cmid}&forceview=1`

/** The course's calendar month view; `time` (unix seconds) picks the month, absent = this month. */
export function moodleMonthUrl(w: MoodleCourseWhere, time?: string): string {
  return `${w.base}/calendar/view.php?view=month&course=${w.courseId}${time ? `&time=${time}` : ''}`
}

/** The course's calendar day view of the day that starts at `dayTs` (unix seconds). */
export function moodleDayUrl(w: MoodleCourseWhere, dayTs: string): string {
  return `${w.base}/calendar/view.php?view=day&time=${dayTs}&course=${w.courseId}`
}

/** Module types whose own page is a plain information page, read with the tree. */
export const MOODLE_INFO_TYPES: ReadonlySet<string> = new Set(['assign', 'workshop', 'forum', 'quiz', 'folder', 'url'])
/** Module types whose page is the material itself, read by `readItem`. */
export const MOODLE_CONTENT_TYPES: ReadonlySet<string> = new Set(['page', 'book', 'resource'])
const READ_TYPES: ReadonlySet<string> = new Set([...MOODLE_INFO_TYPES, ...MOODLE_CONTENT_TYPES])

/**
 * Whether the connector may request this address: only the course page, the course calendar's month
 * and day views, the view page of a module type known to be a plain page (with no parameter beyond
 * the item's id, `forceview` and a book's `chapterid`), the page of one forum discussion (its id
 * alone), and stored files — all under the course's own site root. Never a `sesskey`, never an `action` (an assignment's `editsubmission` / `submit`
 * opens the hand-in form and can start a timed assignment), never `startattempt.php`, never another
 * module type (a lesson or SCORM view can start an attempt).
 */
export function moodleRequestAllowed(base: string, url: string): boolean {
  let u: URL
  let b: URL
  try {
    u = new URL(url)
    b = new URL(base)
  } catch {
    return false
  }
  if (u.origin !== b.origin) return false
  const prefix = b.pathname.replace(/\/+$/, '')
  if (!u.pathname.startsWith(`${prefix}/`)) return false
  const rest = u.pathname.slice(prefix.length)
  const keys = [...u.searchParams.keys()].map((k) => k.toLowerCase())
  if (keys.includes('sesskey') || keys.includes('action')) return false
  if (/startattempt|editsubmission/i.test(u.pathname)) return false
  const only = (allowed: string[]): boolean => keys.every((k) => allowed.includes(k))
  if (rest === COURSE_PATH) return only(['id'])
  if (rest === '/calendar/view.php') return only(['view', 'time', 'course']) && ['month', 'day'].includes(u.searchParams.get('view') ?? '')
  const mod = /^\/mod\/([a-z0-9_]+)\/view\.php$/.exec(rest)
  if (mod) return READ_TYPES.has(mod[1]) && only(['id', 'forceview', 'chapterid'])
  // One discussion of a forum: the posts as any member of the course sees them (a plain page)
  if (rest === FORUM_DISCUSSION_PATH) return only(['d']) && /^\d+$/.test(u.searchParams.get('d') ?? '')
  if (rest.startsWith('/pluginfile.php/')) return only(['forcedownload'])
  return false
}

const FORUM_DISCUSSION_PATH = '/mod/forum/discuss.php'

/** The page of one discussion of a forum. */
export function moodleDiscussionUrl(base: string, discussionId: string): string {
  return `${base}${FORUM_DISCUSSION_PATH}?d=${encodeURIComponent(discussionId)}`
}

/** An activity's type and course-module id from its own address (`<base>/mod/<type>/view.php?id=<cmid>`). */
export function moodleActivityOf(href: string | undefined, base: string): { modType: string; cmid: string } | null {
  if (!href) return null
  let u: URL
  let b: URL
  try {
    u = new URL(href, `${base}/`)
    b = new URL(base)
  } catch {
    return null
  }
  if (u.origin !== b.origin) return null
  const prefix = b.pathname.replace(/\/+$/, '')
  if (!u.pathname.startsWith(`${prefix}/`)) return null
  const m = /^\/mod\/([a-z0-9_]+)\/view\.php$/.exec(u.pathname.slice(prefix.length))
  const id = u.searchParams.get('id')
  return m && id && /^\d+$/.test(id) ? { modType: m[1], cmid: id } : null
}

/**
 * The site root, type and course-module id of an activity's address wherever it was found (a
 * dashboard's timeline links an assignment with `&action=editsubmission`): everything but the id is
 * dropped. null when the address is not `<base>/mod/<type>/view.php?id=<cmid>`.
 */
export function moodleItemWhere(itemUrl: string): { base: string; modType: string; cmid: string } | null {
  let u: URL
  try {
    u = new URL(itemUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const m = /^(.*)\/mod\/([a-z0-9_]+)\/view\.php$/.exec(u.pathname)
  const id = u.searchParams.get('id')
  return m && id && /^\d+$/.test(id) ? { base: `${u.origin}${m[1]}`, modType: m[2], cmid: id } : null
}

/**
 * The course an activity's page belongs to: Moodle puts the course on the page's body as the class
 * `course-<id>`, and the page's own navigation links the course page. The body class decides; the
 * links decide when it is absent and they name one course only. The site's front page is course 1
 * and never a class. null when the page names no course.
 */
export function moodleCourseIdOfPage(html: string, pageUrl: string, base: string): string | null {
  const root = parse(html, { comment: false })
  const fromBody = /(?:^|\s)course-(\d+)(?:\s|$)/.exec(root.querySelector('body')?.getAttribute('class') ?? '')?.[1]
  if (fromBody) return fromBody === '1' ? null : fromBody
  const ids = new Set<string>()
  for (const a of root.querySelectorAll('a[href]')) {
    let href: string
    try {
      href = new URL(a.getAttribute('href') ?? '', pageUrl).href
    } catch {
      continue
    }
    const w = moodleCourseFromUrl(href.split('#')[0])
    if (w && w.base === base && w.courseId !== '1') ids.add(w.courseId)
  }
  return ids.size === 1 ? [...ids][0] : null
}

/** A stored file's address on this site (`<base>/pluginfile.php/<context>/<component>/<area>/…`), query dropped. */
export function moodleStoredFile(href: string | undefined, base: string): { url: string; path: string[] } | null {
  if (!href) return null
  let u: URL
  let b: URL
  try {
    u = new URL(href, `${base}/`)
    b = new URL(base)
  } catch {
    return null
  }
  if (u.origin !== b.origin) return null
  const prefix = `${b.pathname.replace(/\/+$/, '')}/pluginfile.php/`
  if (!u.pathname.startsWith(prefix)) return null
  const path = u.pathname
    .slice(prefix.length)
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s)
      } catch {
        return s
      }
    })
  return path.length >= 4 ? { url: `${u.origin}${u.pathname}`, path } : null
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Page helpers
// ─────────────────────────────────────────────────────────────────────────────────────────────

export function parseMoodleHtml(html: string): HTMLElement {
  return parse(html, { comment: false })
}

function hasClass(el: HTMLElement, cls: string): boolean {
  return (el.getAttribute('class') || '').split(/\s+/).includes(cls)
}

function classes(el: HTMLElement): string[] {
  return (el.getAttribute('class') || '').split(/\s+/).filter(Boolean)
}

/** The page's own identity from `<body>`: its id, and the course and activity it belongs to. */
export function moodlePageIdentity(root: HTMLElement): { pageId: string; classes: string[]; courseId?: string; cmid?: string } {
  const body = root.querySelector('body')
  const cls = body ? classes(body) : []
  const course = cls.map((c) => /^course-(\d+)$/.exec(c)?.[1]).find(Boolean)
  const cmid = cls.map((c) => /^cmid-(\d+)$/.exec(c)?.[1]).find(Boolean)
  return { pageId: body?.getAttribute('id') || '', classes: cls, ...(course ? { courseId: course } : {}), ...(cmid ? { cmid } : {}) }
}

/** A course's own page: `<body>` names the course and the course view. */
export function isMoodleCoursePage(root: HTMLElement, courseId: string): boolean {
  const id = moodlePageIdentity(root)
  return id.courseId === courseId && (id.pageId.startsWith('page-course-view') || id.classes.includes('path-course-view'))
}

/** An absolute web address (http/https) for a raw attribute value, or ''. */
function absolute(raw: string | undefined, pageUrl: string): string {
  const s = (raw || '').trim()
  if (!s || s.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(s)) return ''
  try {
    const u = new URL(s, pageUrl)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : ''
  } catch {
    return ''
  }
}

/** Plain text of a fragment, whole (the connectors' shared converter). */
function textOf(el: HTMLElement | null | undefined): string {
  return el ? htmlToPlainText(el.innerHTML) : ''
}

/** Text of an element without its descendants of one class (an `accesshide` type word). */
function textWithout(el: HTMLElement, cls: string): string {
  const out: string[] = []
  const walk = (n: HTMLElement): void => {
    for (const c of n.childNodes) {
      if (c.nodeType === 1) {
        const e = c as HTMLElement
        if (!hasClass(e, cls)) walk(e)
      } else if (c.nodeType === 3) out.push(c.text)
    }
  }
  walk(el)
  return out.join('').replace(/\s+/g, ' ').trim()
}

/** Every `<a href>` and embedded frame in a fragment, absolute, with its text; no repeats. */
export function moodleLinksOf(els: Array<HTMLElement | null | undefined>, pageUrl: string): CourseLink[] {
  const out: CourseLink[] = []
  const seen = new Set<string>()
  for (const el of els) {
    if (!el) continue
    for (const a of el.querySelectorAll('a[href], iframe[src]')) {
      const href = absolute(a.tagName === 'A' ? a.getAttribute('href') : a.getAttribute('src'), pageUrl)
      if (!href || seen.has(href)) continue
      seen.add(href)
      const text = a.tagName === 'A' ? a.text.replace(/\s+/g, ' ').trim() : ''
      out.push({ text: text || href, href })
    }
  }
  return out
}

/** Moodle's file-type icon name of an `<img>` (`…/f/pdf`, `…/f/video-24`, or `image=f/pdf`), or ''. */
function fileIconOf(img: HTMLElement | null | undefined): string {
  const src = img?.getAttribute('src') || ''
  if (!src) return ''
  let name = ''
  try {
    const u = new URL(src, 'http://x/')
    name = /\/f\/([a-z0-9_-]+)$/i.exec(u.pathname)?.[1] || /^f\/([a-z0-9_-]+)$/i.exec(u.searchParams.get('image') || '')?.[1] || ''
  } catch {
    return ''
  }
  return name.toLowerCase().replace(/-\d+$/, '')
}

/** Moodle's icons for audio, video and pictures (core mimetypes' icon names). */
const MEDIA_ICONS = new Set(['audio', 'video', 'image', 'mp3', 'wav', 'avi', 'mpeg', 'quicktime', 'wmv', 'flash', 'mov', 'bmp', 'gif', 'jpeg', 'png', 'tiff', 'psd', 'eps'])

export function isMoodleMediaIcon(icon: string | undefined): boolean {
  return Boolean(icon && MEDIA_ICONS.has(icon))
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The course page
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface MoodleCourseItem {
  cmid: string
  /** Moodle's module type (`modtype_<type>`): assign, quiz, page, resource, label, … */
  modType: string
  title: string
  /** The activity's own link on the course page; absent when it is shown without one. */
  href?: string
  /** Shown to the student without a link (restricted, not available yet). Never true for a label. */
  hidden: boolean
  /** Text shown on the course page itself: a label's content, or an activity's description shown there. */
  inlineText: string
  inlineLinks: CourseLink[]
  /** Moodle's file-type icon of the item (`pdf`, `video`, …), when it shows one. */
  fileIcon?: string
  /** Activities inside it (a subsection). */
  children: MoodleCourseItem[]
}

export interface MoodleSection {
  /** `section-<db id>` (Moodle 4+), else `section-n<number>` (older markup). */
  key: string
  title: string
  href?: string
  /** The section's summary followed by its labels' text, in order. */
  description: string
  descriptionLinks: CourseLink[]
  items: MoodleCourseItem[]
}

// Moodle 4+: `li[data-for="section"]` / `li[data-for="cmitem"]`. Older (3.x / 4.0, unverified):
// `li.section#section-K` / `li.activity#module-<cmid>` without data-for.
const isSectionEl = (el: HTMLElement): boolean =>
  el.tagName === 'LI' && (el.getAttribute('data-for') === 'section' || (hasClass(el, 'section') && /^section-\d+$/.test(el.getAttribute('id') || '')))
const isCmEl = (el: HTMLElement): boolean =>
  el.tagName === 'LI' && (el.getAttribute('data-for') === 'cmitem' || (hasClass(el, 'activity') && /^module-\d+$/.test(el.getAttribute('id') || '')))

/** The nearest section or activity element around `el` (null at the top). */
function ownerOf(el: HTMLElement): HTMLElement | null {
  let p = el.parentNode as HTMLElement | null
  while (p) {
    if (p.tagName && (isSectionEl(p) || isCmEl(p))) return p
    p = p.parentNode as HTMLElement | null
  }
  return null
}

function owned(container: HTMLElement, selector: string): HTMLElement[] {
  return container.querySelectorAll(selector).filter((e) => ownerOf(e) === container)
}

const INLINE_SELECTORS = ['.activity-altcontent', '.contentwithoutlink' /* 3.x, unverified */, '.contentafterlink' /* 3.x, unverified */]

function parseCm(el: HTMLElement, pageUrl: string, base: string): MoodleCourseItem | null {
  const cmid = el.getAttribute('data-id') || /^module-(\d+)$/.exec(el.getAttribute('id') || '')?.[1] || ''
  if (!/^\d+$/.test(cmid)) return null
  let modType = classes(el).map((c) => /^modtype_([a-z0-9_]+)$/.exec(c)?.[1]).find(Boolean) || ''
  // The activity's own link: the one anchor that opens this course module
  let href = ''
  for (const a of owned(el, 'a[href]')) {
    const act = moodleActivityOf(absolute(a.getAttribute('href'), pageUrl), base)
    if (act && act.cmid === cmid) {
      href = absolute(a.getAttribute('href'), pageUrl)
      if (!modType) modType = act.modType
      break
    }
  }
  if (!modType) return null
  let inline: HTMLElement | null = null
  for (const sel of INLINE_SELECTORS) {
    inline = owned(el, sel)[0] ?? null
    if (inline) break
  }
  let title = ''
  if (modType !== 'label') {
    title = (owned(el, '[data-activityname]')[0]?.getAttribute('data-activityname') || '').trim()
    if (!title) {
      const inst = owned(el, '.instancename')[0]
      title = inst ? textWithout(inst, 'accesshide') : ''
    }
  }
  const icon = fileIconOf(owned(el, 'img')[0])
  // A subsection (Moodle 5, unverified): its own section element nested in the activity
  const children: MoodleCourseItem[] = []
  for (const sub of owned(el, 'li').filter(isSectionEl)) {
    for (const c of owned(sub, 'li').filter(isCmEl)) {
      const item = parseCm(c, pageUrl, base)
      if (item) children.push(item)
    }
  }
  return {
    cmid,
    modType,
    title,
    ...(href ? { href } : {}),
    hidden: modType !== 'label' && !href,
    inlineText: textOf(inline),
    inlineLinks: moodleLinksOf([inline], pageUrl),
    ...(icon ? { fileIcon: icon } : {}),
    children
  }
}

/**
 * The course page's sections, in the order shown, each with its activities in order. A label's text
 * is folded into its section's description. null when the page is not this course's own page (a
 * sign-in page, an error page, another site).
 */
export function parseMoodleCoursePage(html: string, pageUrl: string, w: MoodleCourseWhere): MoodleSection[] | null {
  const root = parseMoodleHtml(html)
  if (!isMoodleCoursePage(root, w.courseId)) return null
  const sections: MoodleSection[] = []
  for (const s of root.querySelectorAll('li').filter((e) => isSectionEl(e) && ownerOf(e) === null)) {
    const dataId = s.getAttribute('data-id') || ''
    const number = s.getAttribute('data-number') || /^section-(\d+)$/.exec(s.getAttribute('id') || '')?.[1] || ''
    const key = /^\d+$/.test(dataId) ? `section-${dataId}` : /^\d+$/.test(number) ? `section-n${number}` : ''
    if (!key) continue
    const nameEl = owned(s, '.sectionname')[0]
    const title = (s.getAttribute('data-sectionname') || (nameEl ? nameEl.text : '') || s.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()
    const href = absolute(nameEl?.querySelector('a[href]')?.getAttribute('href'), pageUrl)
    // The section's own summary: `.summarytext` (4+, unverified: the saved course has none), `.summary` (3.x)
    const summary = owned(s, '.summarytext')[0] ?? owned(s, '.summary')[0] ?? null
    const parts = [textOf(summary)]
    const links = moodleLinksOf([summary], pageUrl)
    const items: MoodleCourseItem[] = []
    for (const c of owned(s, 'li').filter(isCmEl)) {
      const item = parseCm(c, pageUrl, w.base)
      if (!item) continue
      if (item.modType !== 'label') {
        items.push(item)
        continue
      }
      // A label has no page: its text and links belong to the section, in the order shown
      parts.push(item.inlineText)
      for (const l of item.inlineLinks) if (!links.some((x) => x.href === l.href)) links.push(l)
    }
    sections.push({
      key,
      title: title || 'Untitled',
      ...(href ? { href } : {}),
      description: parts.filter(Boolean).join('\n\n'),
      descriptionLinks: links,
      items
    })
  }
  return sections
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// An activity's own page
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface MoodleStoredFileRef {
  /** Absolute stored-file address, no query. */
  url: string
  /** The file's path inside its area (`sub/Name.pdf`), decoded: stable across revisions. */
  key: string
  name: string
  icon?: string
}

export interface MoodleAssignState {
  /** The page shows the student's submission status table. */
  statusTable: boolean
  /** `submissionstatussubmitted`: handed in. */
  submitted: boolean
  /** A link or GET form whose `action` is `editsubmission`: the portal still takes work. */
  editControl: boolean
  /** The status table marks the time left as `overdue`. */
  overdue: boolean
  /** Submission plugins the page names by class (`summary_assignsubmission_<plugin>`). */
  handIn?: CourseHandIn[]
}

export interface MoodleQuizState {
  /** The POST form to `mod/quiz/startattempt.php` (start, continue or re-attempt). Never requested. */
  startForm: boolean
  /** A link to `mod/quiz/review.php?attempt=…`: a finished attempt the student may review. */
  review: boolean
  /** Attempt summary tables the page shows (finished, or in progress with a continue form). */
  attempts: number
}

export interface MoodleActivityPage {
  cmid: string
  modType: string
  /** The activity's description (intro) as text, whole, with its rubric when it has one. */
  description: string
  descriptionLinks: CourseLink[]
  /** Stored files the page lists as its own: a folder's files, an assignment's intro attachments. */
  files: MoodleStoredFileRef[]
  assign?: MoodleAssignState
  quiz?: MoodleQuizState
  /** For a web-address activity: the outside address it opens. */
  outsideUrl?: string
  /** For a forum: the discussions its page lists, in the page's order (newest first as Moodle lists them). */
  discussions?: MoodleDiscussionRef[]
}

export interface MoodleDiscussionRef {
  id: string
  title: string
}

/** One post of a discussion, as its page shows it. */
export interface MoodlePost {
  subject: string
  author: string
  text: string
}

/** The discussions a forum's page links to (`<base>/mod/forum/discuss.php?d=<id>`), each once, in order. */
export function moodleDiscussionsOf(scope: HTMLElement, pageUrl: string, base: string): MoodleDiscussionRef[] {
  const out: MoodleDiscussionRef[] = []
  const prefix = (() => {
    try {
      return new URL(base).pathname.replace(/\/+$/, '')
    } catch {
      return ''
    }
  })()
  for (const a of scope.querySelectorAll('a[href]')) {
    let u: URL
    try {
      u = new URL(a.getAttribute('href') || '', pageUrl)
    } catch {
      continue
    }
    if (u.origin !== new URL(pageUrl).origin || u.pathname !== `${prefix}${FORUM_DISCUSSION_PATH}`) continue
    const id = u.searchParams.get('d') || ''
    if (!/^\d+$/.test(id)) continue
    const title = (a.getAttribute('aria-label') || a.text || '').replace(/\s+/g, ' ').trim()
    const known = out.find((d) => d.id === id)
    // The first link with words names the discussion (a later one is its date or its last poster)
    if (known) {
      if (!known.title && title) known.title = title
      continue
    }
    out.push({ id, title })
  }
  return out
}

/**
 * The posts of one discussion page, in the page's order (the first post, then the replies). A post
 * is an element marked as one (`data-region="post"`; `.forumpost` on older versions, from knowledge
 * of the markup, unverified); its own subject, author and text are the first of each inside it, so
 * a reply nested in it is read as its own post.
 */
export function parseMoodleDiscussionPage(html: string): MoodlePost[] {
  const root = parseMoodleHtml(html)
  let posts = root.querySelectorAll('[data-region="post"]')
  if (posts.length === 0) posts = root.querySelectorAll('.forumpost')
  const out: MoodlePost[] = []
  const line = (e: HTMLElement | null | undefined): string => (e ? e.text.replace(/\s+/g, ' ').trim() : '')
  for (const post of posts) {
    const body = post.querySelector('.post-content-container') ?? post.querySelector('.posting')
    const text = textOf(body)
    if (!text) continue
    const subject = line(post.querySelector('[data-region-content="forum-post-core-subject"]') ?? post.querySelector('.subject'))
    const header = post.querySelector('header') ?? post.querySelector('.author')
    const author = line(header?.querySelectorAll('a[href]').find((a) => /\/user\/(?:view|profile)\.php/.test(a.getAttribute('href') || '')))
    out.push({ subject, author, text })
  }
  return out
}

/** A rubric (`.gradingform_rubric`) as text, in the same shape the other connectors give one. */
export function moodleRubricText(root: HTMLElement): string {
  const rubric = root.querySelector('.gradingform_rubric')
  if (!rubric) return ''
  const lines: string[] = []
  const desc = root.querySelector('.gradingform_rubric-description')?.text.replace(/\s+/g, ' ').trim() || ''
  lines.push(desc ? `Rubric: ${desc}` : 'Rubric')
  for (const tr of rubric.querySelectorAll('tr.criterion')) {
    const name = tr.querySelector('td.description')?.text.replace(/\s+/g, ' ').trim() || ''
    if (!name) continue
    lines.push(`- ${name}`)
    for (const level of tr.querySelectorAll('td.level')) {
      const def = level.querySelector('.definition')?.text.replace(/\s+/g, ' ').trim() || ''
      const score = level.querySelector('.scorevalue')?.text.replace(/\s+/g, ' ').trim() || ''
      if (def || score) lines.push(`  ${score ? `${score} pts: ` : ''}${def}`.trimEnd())
    }
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

function storedFileRef(href: string, name: string, icon: string, base: string): MoodleStoredFileRef | null {
  const f = moodleStoredFile(href, base)
  if (!f) return null
  // <context>/<component>/<area>/<item id>/<path…>: the item id is a revision in some areas, so the
  // key is the path after it (an area with no item id: everything after the area)
  const key = (f.path.length >= 5 ? f.path.slice(4) : f.path.slice(3)).join('/')
  const fileName = f.path[f.path.length - 1]
  return { url: f.url, key, name: name || fileName, ...(icon ? { icon } : {}) }
}

/** Whether a form or link on the page asks Moodle for `action=<value>` (GET forms carry it as a hidden input). */
function hasActionControl(root: HTMLElement, value: string): boolean {
  for (const form of root.querySelectorAll('form')) {
    const method = (form.getAttribute('method') || 'get').toLowerCase()
    if (method !== 'get') continue
    if (form.querySelectorAll('input[name="action"]').some((i) => i.getAttribute('value') === value)) return true
  }
  return root.querySelectorAll('a[href]').some((a) => {
    try {
      return new URL(a.getAttribute('href') || '', 'http://x/').searchParams.get('action') === value
    } catch {
      return false
    }
  })
}

function formTo(root: HTMLElement, pathEnd: string): boolean {
  return root.querySelectorAll('form').some((f) => {
    try {
      return new URL(f.getAttribute('action') || '', 'http://x/').pathname.endsWith(pathEnd)
    } catch {
      return false
    }
  })
}

const ASSIGN_HAND_IN: Record<string, CourseHandIn> = { onlinetext: 'text', file: 'file' }

/**
 * An activity's own page as data. null when the page is not this activity's (`<body>` carries
 * another `cmid-` or none: a sign-in page, an error page).
 */
export function parseMoodleActivityPage(html: string, pageUrl: string, base: string, cmid: string, modType: string): MoodleActivityPage | null {
  const root = parseMoodleHtml(html)
  if (moodlePageIdentity(root).cmid !== cmid) return null
  const intro = root.querySelector('#intro') ?? root.querySelector('.activity-description')
  const main = root.querySelector('[role="main"]') ?? root.querySelector('#region-main')
  const rubric = moodleRubricText(root)
  const page: MoodleActivityPage = {
    cmid,
    modType,
    description: [textOf(intro), rubric].filter(Boolean).join('\n\n'),
    descriptionLinks: moodleLinksOf([intro], pageUrl),
    files: []
  }
  const addFile = (a: HTMLElement): void => {
    const href = absolute(a.getAttribute('href'), pageUrl)
    const icon = fileIconOf(a.closest('li')?.querySelector('img') ?? null)
    const ref = storedFileRef(href, a.text.replace(/\s+/g, ' ').trim(), icon, base)
    if (ref && !page.files.some((f) => f.key === ref.key)) page.files.push(ref)
  }
  if (modType === 'folder') {
    for (const a of (main ?? root).querySelectorAll('a[href]')) {
      const f = moodleStoredFile(absolute(a.getAttribute('href'), pageUrl), base)
      if (f && f.path[1] === 'mod_folder') addFile(a)
    }
  } else if (intro) {
    // Files the description carries (an assignment's intro attachments, a handout linked inline)
    for (const a of intro.querySelectorAll('a[href]')) addFile(a)
  }
  if (modType === 'assign') {
    const handIn = handInList(
      root
        .querySelectorAll('[class*="summary_assignsubmission_"]')
        .flatMap((e) => classes(e))
        .map((c) => /^summary_assignsubmission_([a-z]+)(?:_\d+)?$/.exec(c)?.[1])
        .map((p) => (p ? ASSIGN_HAND_IN[p] : undefined))
    )
    page.assign = {
      statusTable: Boolean(root.querySelector('.submissionstatustable') || root.querySelector('[class*="submissionstatus"]')),
      submitted: Boolean(root.querySelector('.submissionstatussubmitted')),
      editControl: hasActionControl(root, 'editsubmission'),
      overdue: Boolean(root.querySelector('.submissionstatustable .overdue') || root.querySelector('.submissionsummarytable .overdue')),
      ...(handIn ? { handIn } : {})
    }
  }
  if (modType === 'quiz') {
    const review = root.querySelectorAll('a[href]').some((a) => {
      try {
        const u = new URL(a.getAttribute('href') || '', pageUrl)
        return u.pathname.endsWith('/mod/quiz/review.php') && u.searchParams.has('attempt')
      } catch {
        return false
      }
    })
    // Moodle 5: one `quizreviewsummary` table per attempt; older: one `quizattemptsummary` table with a row each (unverified)
    const cards = root.querySelectorAll('table.quizreviewsummary').length
    const rows = root.querySelectorAll('table.quizattemptsummary tbody tr').length
    page.quiz = { startForm: formTo(root, '/mod/quiz/startattempt.php'), review, attempts: cards || rows }
  }
  if (modType === 'forum') {
    const listed = moodleDiscussionsOf(main ?? root, pageUrl, base)
    if (listed.length) page.discussions = listed
  }
  if (modType === 'url') {
    const scope = main ?? root
    const candidates = [
      ...scope.querySelectorAll('.urlworkaround a[href]').map((a) => a.getAttribute('href')),
      // Embedded or framed display (from knowledge of mod/url, unverified)
      ...scope.querySelectorAll('iframe[src], embed[src]').map((e) => e.getAttribute('src')),
      ...scope.querySelectorAll('object[data]').map((e) => e.getAttribute('data')),
      ...root.querySelectorAll('frame[src]').map((e) => e.getAttribute('src'))
    ]
    for (const raw of candidates) {
      const href = absolute(raw, pageUrl)
      if (!href || moodleActivityOf(href, base)) continue
      page.outsideUrl = href
      break
    }
  }
  return page
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Content pages (read by readItem)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Page furniture inside the main region: activity header, completion, navigation, "last modified". */
const FURNITURE = [
  '.activity-header',
  '[data-region="activity-information"]',
  '.completion-info',
  '.automatic-completion-conditions',
  '.tertiary-navigation',
  '.activity-navigation',
  '.modified',
  '.book_toc',
  '.navtop',
  '.navbottom',
  'script',
  'style',
  'noscript'
]

/**
 * The page's own content as HTML (the main region without its furniture), or null when the page is
 * not this activity's. A book chapter's content is `.book_content` when the page has it.
 */
export function moodleMainContentHtml(html: string, cmid: string): string | null {
  const root = parseMoodleHtml(html)
  if (moodlePageIdentity(root).cmid !== cmid) return null
  const main = root.querySelector('.book_content') ?? root.querySelector('[role="main"]') ?? root.querySelector('#region-main')
  if (!main) return null
  for (const sel of FURNITURE) for (const e of main.querySelectorAll(sel)) e.remove()
  return main.innerHTML
}

/** A book's chapters in its table of contents order (`view.php?id=<cmid>&chapterid=<n>`), unverified. */
export function moodleBookChapters(html: string, pageUrl: string, base: string, cmid: string): string[] {
  const root = parseMoodleHtml(html)
  const out: string[] = []
  for (const a of root.querySelectorAll('.book_toc a[href]')) {
    const href = absolute(a.getAttribute('href'), pageUrl)
    const act = moodleActivityOf(href, base)
    const chapter = href ? new URL(href).searchParams.get('chapterid') : null
    if (!act || act.cmid !== cmid || act.modType !== 'book' || !chapter || !/^\d+$/.test(chapter)) continue
    const url = `${moodleActivityUrl(base, 'book', cmid)}&chapterid=${chapter}`
    if (!out.includes(url)) out.push(url)
  }
  return out
}

/** The stored file a resource's own page shows or links (embedded, framed or a link to open it). */
export function moodleResourceFile(html: string, pageUrl: string, base: string, cmid: string): string | null {
  const root = parseMoodleHtml(html)
  if (moodlePageIdentity(root).cmid !== cmid) return null
  const scope = root.querySelector('[role="main"]') ?? root.querySelector('#region-main') ?? root
  const raws = [
    ...scope.querySelectorAll('object[data]').map((e) => e.getAttribute('data')),
    ...scope.querySelectorAll('embed[src], iframe[src], img[src]').map((e) => e.getAttribute('src')),
    ...scope.querySelectorAll('a[href]').map((e) => e.getAttribute('href'))
  ]
  for (const raw of raws) {
    const f = moodleStoredFile(absolute(raw, pageUrl), base)
    if (f && f.path[1] === 'mod_resource') return f.url
  }
  return null
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The calendar
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Event types that are a due date (`due`), and the last date work is taken (`close`; workshop's `closesubmission`, unverified). */
const DUE_EVENTS: ReadonlySet<string> = new Set(['due'])
const CLOSE_EVENTS: ReadonlySet<string> = new Set(['close', 'closesubmission'])

export const isMoodleDateEvent = (eventType: string): boolean => DUE_EVENTS.has(eventType) || CLOSE_EVENTS.has(eventType)

export interface MoodleMonth {
  /** The neighbouring months' `time` values, from the page's own navigation links. */
  prevTime?: string
  nextTime?: string
  days: Array<{ dayTs: string; events: Array<{ cmid: string; eventType: string }> }>
}

function timeParam(href: string | undefined, pageUrl: string): string | undefined {
  const abs = absolute(href, pageUrl)
  if (!abs) return undefined
  const t = new URL(abs).searchParams.get('time')
  return t && /^\d+$/.test(t) ? t : undefined
}

/** A calendar month page: each day cell (`td[data-day-timestamp]`) and the activities its events open. */
export function parseMoodleMonth(html: string, pageUrl: string, base: string): MoodleMonth {
  const root = parseMoodleHtml(html)
  const month: MoodleMonth = { days: [] }
  const prev = root.querySelector('a.arrow_link.previous')
  const next = root.querySelector('a.arrow_link.next')
  const prevTime = timeParam(prev?.getAttribute('href'), pageUrl)
  const nextTime = timeParam(next?.getAttribute('href'), pageUrl)
  if (prevTime) month.prevTime = prevTime
  if (nextTime) month.nextTime = nextTime
  for (const td of root.querySelectorAll('td[data-day-timestamp]')) {
    const dayTs = td.getAttribute('data-day-timestamp') || ''
    if (!/^\d+$/.test(dayTs)) continue
    const events: Array<{ cmid: string; eventType: string }> = []
    for (const li of td.querySelectorAll('[data-region="event-item"]')) {
      const eventType = li.getAttribute('data-event-eventtype') || ''
      const link = li.querySelector('a[data-action="view-event"]') ?? li.querySelector('a[href]')
      const act = moodleActivityOf(absolute(link?.getAttribute('href'), pageUrl), base)
      if (act && eventType) events.push({ cmid: act.cmid, eventType })
    }
    if (events.length) month.days.push({ dayTs, events })
  }
  return month
}

export interface MoodleEventTime {
  cmid: string
  eventType: string
  /** Epoch ms. */
  at: number
}

/**
 * Event cards of a day (or upcoming) view: `div[data-type="event"]`, each with its type, its course
 * (`data-course-id`, when given, must be this course) and its exact time — `[data-timestamp]`, else
 * the `time` of its link to the day view (unix seconds).
 */
export function parseMoodleEventCards(html: string, pageUrl: string, w: MoodleCourseWhere): MoodleEventTime[] {
  const root = parseMoodleHtml(html)
  const out: MoodleEventTime[] = []
  for (const card of root.querySelectorAll('div[data-type="event"]')) {
    const course = card.getAttribute('data-course-id')
    if (course && course !== w.courseId) continue
    const eventType = card.getAttribute('data-event-eventtype') || ''
    let act: { cmid: string } | null = null
    for (const a of [...card.querySelectorAll('a.card-link'), ...card.querySelectorAll('a[href]')]) {
      act = moodleActivityOf(absolute(a.getAttribute('href'), pageUrl), w.base)
      if (act) break
    }
    if (!act || !eventType) continue
    let secs = card.querySelector('[data-timestamp]')?.getAttribute('data-timestamp') || ''
    if (!/^\d+$/.test(secs)) {
      secs = ''
      for (const a of card.querySelectorAll('a[href]')) {
        const abs = absolute(a.getAttribute('href'), pageUrl)
        if (!abs) continue
        const u = new URL(abs)
        if (u.pathname.endsWith('/calendar/view.php') && u.searchParams.get('view') === 'day' && /^\d+$/.test(u.searchParams.get('time') || '')) {
          secs = u.searchParams.get('time') as string
          break
        }
      }
    }
    if (!secs) continue
    out.push({ cmid: act.cmid, eventType, at: Number(secs) * 1000 })
  }
  return out
}

export interface MoodleDates {
  dueAt?: string
  closesAt?: string
}

/** Due and close dates per activity: `due` → due date; `close` → last date, and due date when there is no `due`. */
export function moodleDatesFromEvents(events: MoodleEventTime[]): Map<string, MoodleDates> {
  const out = new Map<string, MoodleDates>()
  for (const e of events) {
    if (!Number.isFinite(e.at)) continue
    const iso = new Date(e.at).toISOString()
    const d = out.get(e.cmid) ?? {}
    if (DUE_EVENTS.has(e.eventType) && !d.dueAt) d.dueAt = iso
    if (CLOSE_EVENTS.has(e.eventType) && !d.closesAt) d.closesAt = iso
    out.set(e.cmid, d)
  }
  for (const d of out.values()) if (!d.dueAt && d.closesAt) d.dueAt = d.closesAt
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The tree (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A node kind per Moodle module type. A `checklist` plugin is a self-tracking list. */
export function moodleNodeKind(modType: string): CourseNodeKind {
  switch (modType) {
    case 'assign':
    case 'workshop':
      return 'assignment'
    case 'forum':
      return 'discussion'
    case 'quiz':
      return 'quiz'
    case 'page':
    case 'book':
    case 'resource':
      return 'file'
    case 'folder':
    case 'subsection':
      return 'module'
    case 'url':
      return 'link'
    case 'lti':
      return 'tool'
    case 'checklist':
      return 'checklist'
    default:
      return 'other'
  }
}

export interface MoodleCourseData {
  where: MoodleCourseWhere
  sections: MoodleSection[]
  /** Information pages read, by course-module id. */
  pages: Map<string, MoodleActivityPage>
  dates: Map<string, MoodleDates>
}

type Built = CourseNode

/** Turns what the portal answered into a course tree. Pure. */
export function buildMoodleCourseTree(data: MoodleCourseData, course: { name: string; courseUrl: string }, readAt = Date.now()): CourseTree {
  const { base } = data.where
  const nodes: Built[] = []
  const used = new Set<string>()
  const push = (n: Omit<Built, 'order'>, order: number): boolean => {
    if (used.has(n.id)) return false
    used.add(n.id)
    nodes.push({ ...n, order })
    return true
  }

  const fileChildren = (cmid: string, files: MoodleStoredFileRef[], parentId: string, hidden: boolean): void => {
    let order = 0
    for (const f of files) {
      const media = isMoodleMediaIcon(f.icon) || isMediaFileName(f.name)
      const fileName = /\.[a-z0-9]{1,8}$/i.test(f.name) ? f.name : f.key.split('/').pop() || f.name
      if (
        push(
          {
            id: `file:${cmid}/${f.key}`,
            parentId,
            kind: 'file',
            title: f.name,
            url: f.url,
            ...(fileName ? { fileName } : {}),
            readable: !media,
            ...(hidden ? { hidden: true } : {})
          },
          order
        )
      )
        order++
    }
  }

  const itemNodes = (items: MoodleCourseItem[], parentId: string, parentHidden: boolean): void => {
    let order = 0
    for (const it of items) {
      const kind = moodleNodeKind(it.modType)
      const id = `${kind}:${it.cmid}`
      const page = data.pages.get(it.cmid)
      const own = moodleActivityUrl(base, it.modType, it.cmid)
      const hidden = parentHidden || it.hidden
      const description = page?.description || it.inlineText
      const links = page ? page.descriptionLinks : it.inlineLinks
      const dates = data.dates.get(it.cmid)
      const node: Omit<Built, 'order'> = {
        id,
        parentId,
        kind,
        title: it.title || 'Untitled',
        url: own,
        // A forum with discussions has more to read than its description: what was posted there
        readable: (kind === 'file' && !(it.modType === 'resource' && isMoodleMediaIcon(it.fileIcon))) || Boolean(page?.discussions?.length),
        ...(description ? { description } : {}),
        ...(links.length ? { descriptionLinks: links } : {}),
        ...(dates?.dueAt && kind !== 'module' && kind !== 'file' ? { dueAt: dates.dueAt } : {}),
        ...(page?.assign?.handIn ? { handIn: [...page.assign.handIn] } : {}),
        ...(hidden ? { hidden: true } : {})
      }
      if (kind === 'link' && page?.outsideUrl) {
        node.url = page.outsideUrl
        node.altUrls = [own]
      }
      if (!push(node, order)) continue
      order++
      if (page && page.files.length) fileChildren(it.cmid, page.files, id, hidden)
      if (it.children.length) itemNodes(it.children, id, hidden)
    }
  }

  let order = 0
  for (const s of data.sections) {
    const id = `module:${s.key}`
    const ok = push(
      {
        id,
        parentId: null,
        kind: 'module',
        title: s.title,
        ...(s.href ? { url: s.href } : {}),
        readable: false,
        ...(s.description ? { description: s.description } : {}),
        ...(s.descriptionLinks.length ? { descriptionLinks: s.descriptionLinks } : {})
      },
      order
    )
    if (!ok) continue
    order++
    itemNodes(s.items, id, false)
  }
  return { version: 1, sourceId: MOODLE_SOURCE_ID, courseName: course.name, courseUrl: course.courseUrl, readAt, nodes }
}

/** Every activity of the course page, subsections' included, in order. */
export function moodleCourseItems(sections: MoodleSection[]): MoodleCourseItem[] {
  const out: MoodleCourseItem[] = []
  const walk = (list: MoodleCourseItem[]): void => {
    for (const it of list) {
      out.push(it)
      walk(it.children)
    }
  }
  for (const s of sections) walk(s.items)
  return out
}
