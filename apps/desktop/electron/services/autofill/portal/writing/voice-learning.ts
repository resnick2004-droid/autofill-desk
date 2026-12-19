/**
 * Zero-setup writing voice: learn how the student writes from their OWN past posts in a course's
 * discussions (read-only), so a drafted post sounds like them without any Voice-tab setup.
 *
 * Reactive and cached per course (AGENTS.md principle 4): runs only when an open-writing task needs
 * it and the course has no fresh learned voice. Universal signals only — never a site's ids,
 * classes or URL paths:
 *   - who is signed in: accessible names of the account/avatar control in the page chrome
 *     ("<Name>, avatar", "Account menu for <Name>", "Logged in as <Name>");
 *   - who wrote a post: author bylines ("<Name> posted <date>", "Posted by <Name>", "by <Name> - <date>",
 *     or the bare name heading a post inside article / listitem / comment / row structures);
 *   - where the post text is: the prose under that byline (shadow roots included), never a reply
 *     nested under it with another byline;
 *   - where the discussions are: a "Discussions" / "Forums" link, then topic links in the content
 *     (not the chrome), then the thread link next to the student's byline.
 *
 * Navigation only: every page is opened by its link address in a temporary tab after the persist
 * gate says the link only navigates; nothing is ever clicked. Post text stays in userData (via the
 * caller's store); logs carry counts and short titles only.
 */
import { PAGE_VOICE_LEARNING_PAGE } from '../../browser/page-bundle.generated'
import { pageScriptCall } from '../../browser/page-script-call'
import { classifyControl } from '../safety/persist-gate'

export interface VoicePageLink {
  text: string
  href: string
  /** Inside header / nav / banner / menus (page chrome), not the content */
  inChrome: boolean
  /** Text of the row/list item around the link (<= 300 chars) */
  rowText: string
  /** The signed-in student's name appears in that row (e.g. "last post by <Name>", "Started by <Name>") */
  rowMentionsMe: boolean
}

export interface VoicePagePost {
  author: string
  title: string
  dateText: string
  isReply: boolean
  /** Post text (prose under the byline), '' when the page only lists the post */
  body: string
  words: number
  /** Link to the post's own page (thread) when the body is not shown here */
  threadHref: string
}

export interface VoicePageScan {
  url: string
  title: string
  identity: { name: string; source: string } | null
  /** The student's own posts on this page */
  posts: VoicePagePost[]
  /** Bylines by anyone else (counted only, never kept) */
  otherBylines: number
  links: VoicePageLink[]
}

/**
 * Read-only page script (single expression returning a JSON string). Walks the document, open
 * shadow roots and same-origin frames.
 */
export function buildVoiceLearningPageScript(knownName = ''): string {
  return pageScriptCall(PAGE_VOICE_LEARNING_PAGE, { known: String(knownName || '').slice(0, 80) })
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (main process)

export function normalizePersonName(name: string): string {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Course key for per-course voice data ("ECON-320-351: Intro…" and "econ 320 351 intro…" match). */
export function courseVoiceKey(course: string): string {
  return String(course || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function pathOf(url: string): { host: string; path: string } | null {
  try {
    const u = new URL(url)
    return { host: u.host.toLowerCase(), path: u.pathname.replace(/\/+$/, '') || '/' }
  } catch {
    return null
  }
}

function sameDoc(a: string, b: string): boolean {
  const x = pathOf(a)
  const y = pathOf(b)
  if (!x || !y) return false
  if (x.host !== y.host || x.path !== y.path) return false
  // Same path, different query = a different page on query-routed portals (?id=1 vs ?id=2)
  const qa = new URL(a).searchParams
  const qb = new URL(b).searchParams
  const keys = new Set([...qa.keys(), ...qb.keys()])
  for (const k of keys) if (qa.get(k) !== qb.get(k) && /^(?:id|d|f|t|forum|topic|thread|discussion|tid|fid)$/i.test(k)) return false
  return true
}

/** Link is safe to open: plain navigation by the persist gate, http(s), not the account/sign-out. */
export function isReadOnlyLink(link: { text: string; href: string }): boolean {
  if (!/^https?:\/\//i.test(link.href)) return false
  const cls = classifyControl({ label: link.text, role: 'link', href: link.href })
  return cls.effect === 'navigate'
}

const INDEX_LABEL_RE =
  /^(?:(?:all|course|class|my)\s+)?(?:discussions?|discussion\s+(?:boards?|forums?|lists?|topics|area)|forums?|forum\s+list|message\s+boards?|boards?|discussions?\s+list|discussions?\s+home)(?:\s+(?:selected|current page))?$/i

/** The course's discussion index link ("Discussions", "Forums", "Discussion Board"…), or null. Pure. */
export function findDiscussionIndexLink(links: VoicePageLink[], currentUrl: string): VoicePageLink | null {
  const cur = pathOf(currentUrl)
  const cands = links.filter((l) => {
    const label = l.text.replace(/\(\s*\d+\s*\)|\d+\s+unread/gi, ' ').replace(/\s+/g, ' ').trim()
    if (!INDEX_LABEL_RE.test(label)) return false
    const p = pathOf(l.href)
    if (!p || (cur && p.host !== cur.host)) return false
    return isReadOnlyLink(l)
  })
  if (!cands.length) return null
  // Prefer an in-content/breadcrumb link (course-scoped) over a global chrome link, then "list"/"discussions"
  const score = (l: VoicePageLink): number =>
    (l.inChrome ? 0 : 2) + (/\b(?:list|board|forums?)\b/i.test(l.text) ? 1 : 0) + (/^discussions?$/i.test(l.text.trim()) ? 1 : 0)
  return [...cands].sort((a, b) => score(b) - score(a))[0]
}

const TOPIC_UI_LABEL_RE =
  /^(?:unread\b|subscribe|subscriptions?|unsubscribe|mark\b|rss|settings|preferences|help|print|export|search|filter|sort|expand|collapse|show|hide|view\s+(?:all|history|statistics)|statistics|manage|edit|delete|(?:new|start|create|add)\s+(?:a\s+)?(?:thread|post|topic|discussion|forum)|compose|reply\b|discussions?\s+list|forums?\s+list|discussions?$|forums?$|grades?$|content$|assignments?$|quizzes$|calendar$|classlist$|groups?$|attendance$|home$|syllabus$|announcements?$|modules?$|files$|people$|pages$)/i
const FORUMISH_PATH_RE = /discuss|forum|topic|thread|board|post|conversation|message/i
const FORUMISH_TEXT_RE = /\b(?:discussion|discuss|forum|topic|thread|week|module|unit|post|reflection|journal|introduc)/i

export interface TopicLinkPick {
  href: string
  text: string
  mentionsMe: boolean
}

/** Topic/forum links on a discussion index (content area, same site, navigation only). Pure. */
export function pickTopicLinks(
  links: VoicePageLink[],
  indexUrl: string,
  opts: { skipUrls?: string[]; max?: number } = {}
): TopicLinkPick[] {
  const idx = pathOf(indexUrl)
  if (!idx) return []
  const idxDir = idx.path.replace(/\/[^/]*$/, '/')
  const skip = opts.skipUrls ?? []
  const byUrl = new Map<string, TopicLinkPick & { score: number; order: number }>()
  links.forEach((l, order) => {
    if (l.inChrome) return
    const p = pathOf(l.href)
    if (!p || p.host !== idx.host) return
    const text = l.text.trim()
    if (TOPIC_UI_LABEL_RE.test(text) || text.length < 3) return
    if (!isReadOnlyLink(l)) return
    if (sameDoc(l.href, indexUrl) || skip.some((s) => sameDoc(l.href, s))) return
    let score = 0
    if (FORUMISH_PATH_RE.test(p.path) || FORUMISH_PATH_RE.test(new URL(l.href).search)) score += 3
    if (p.path.startsWith(idxDir) && p.path !== idx.path) score += 2
    if (l.rowText) score += 1
    if (FORUMISH_TEXT_RE.test(`${text} ${l.rowText}`)) score += 1
    if (score < 4) return
    const key = `${p.host}${p.path}?${new URL(l.href).searchParams.toString()}`.replace(/[?&](?:sort|filter|page|unread|ou)=[^&]*/gi, '')
    const prev = byUrl.get(key)
    const pick = { href: l.href.split('#')[0], text: text.slice(0, 120), mentionsMe: l.rowMentionsMe, score, order }
    if (!prev) byUrl.set(key, pick)
    else if (pick.mentionsMe && !prev.mentionsMe) byUrl.set(key, { ...prev, mentionsMe: true })
  })
  return [...byUrl.values()]
    .sort((a, b) => Number(b.mentionsMe) - Number(a.mentionsMe) || a.order - b.order)
    .slice(0, opts.max ?? 10)
    .map(({ href, text, mentionsMe }) => ({ href, text, mentionsMe }))
}

export interface LearnedPost {
  title: string
  dateText: string
  isReply: boolean
  text: string
  words: number
  /** Fingerprint of the normalized opening (a list preview and the full post dedupe), never the text */
  fingerprint: string
}

export const MIN_POST_WORDS = 25
export const MAX_POST_WORDS = 1400

export function fingerprintText(text: string): string {
  const n = normalizePersonName(text).replace(/[^a-z0-9 ]/g, '').slice(0, 2000)
  let h1 = 0x811c9dc5
  let h2 = 0
  for (let i = 0; i < n.length; i++) {
    h1 = Math.imul(h1 ^ n.charCodeAt(i), 0x01000193) >>> 0
    h2 = (h2 * 31 + n.charCodeAt(i)) >>> 0
  }
  return `${h1.toString(36)}${h2.toString(36)}`
}

/** Validates a scanned own post as a voice sample (real prose, sane length). Pure. */
export function toLearnedPost(p: VoicePagePost, fallbackTitle = ''): LearnedPost | null {
  const text = String(p.body || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
  const words = (text.match(/[\p{L}0-9']+/gu) || []).length
  if (words < MIN_POST_WORDS || words > MAX_POST_WORDS) return null
  // Mostly letters (not a table of numbers / a pasted grade list)
  const letters = (text.match(/\p{L}/gu) || []).length
  if (letters / Math.max(1, text.length) < 0.55) return null
  return {
    title: (p.title || fallbackTitle || 'Discussion post').replace(/\s+/g, ' ').trim().slice(0, 140),
    dateText: p.dateText || '',
    isReply: Boolean(p.isReply),
    text: text.slice(0, 4000),
    words,
    fingerprint: fingerprintText(text.slice(0, 240))
  }
}

/** Short, log-safe preview of a sample (never the full text). */
export function snippet(text: string, max = 60): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

// ---------------------------------------------------------------------------------------------
// Crawl (injectable browser ops so tests can drive it with local pages)

export interface VoiceLearningOps {
  /** Reads the task page itself (already open; read-only script) */
  scanCurrentPage: (script: string) => Promise<string | null>
  /** Opens a temporary tab at url and returns a handle, or null */
  openTemp: (url: string) => Promise<unknown | null>
  /** Navigates the temporary tab; false on failure */
  navigateTemp: (tab: unknown, url: string) => Promise<unknown | null>
  scanTemp: (tab: unknown, script: string) => Promise<string | null>
  closeTemp: (tab: unknown) => Promise<void>
}

export interface VoiceLearningParams {
  currentUrl: string
  courseUrl?: string
  courseName: string
  ops: VoiceLearningOps
  signal?: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  maxPosts?: number
  maxPageLoads?: number
  timeBudgetMs?: number
}

export type VoiceLearningStatus = 'learned' | 'none-found' | 'no-identity' | 'no-discussions' | 'failed'

export interface VoiceLearningResult {
  status: VoiceLearningStatus
  posts: LearnedPost[]
  identityFound: boolean
  pagesRead: number
  topicsVisited: number
  classmatePostsSeen: number
  reason: string
}

function parseScan(raw: string | null): VoicePageScan | null {
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as VoicePageScan
    return s && Array.isArray(s.posts) && Array.isArray(s.links) ? s : null
  } catch {
    return null
  }
}

/**
 * Finds the student's own past posts in this course's discussions. Read-only: links are opened by
 * address in one temporary tab (persist gate checked), nothing is clicked or typed.
 */
export async function learnVoiceFromPortal(params: VoiceLearningParams): Promise<VoiceLearningResult> {
  const { ops, signal, onLog } = params
  const maxPosts = params.maxPosts ?? 8
  const maxLoads = params.maxPageLoads ?? 14
  const deadline = Date.now() + (params.timeBudgetMs ?? 100_000)
  const result: VoiceLearningResult = {
    status: 'none-found',
    posts: [],
    identityFound: false,
    pagesRead: 0,
    topicsVisited: 0,
    classmatePostsSeen: 0,
    reason: ''
  }
  const seenFp = new Set<string>()
  let name = ''
  const absorb = (scan: VoicePageScan, fallbackTitle: string): VoicePagePost[] => {
    result.classmatePostsSeen += scan.otherBylines || 0
    const needThread: VoicePagePost[] = []
    for (const p of scan.posts) {
      const lp = toLearnedPost(p, fallbackTitle)
      if (lp) {
        if (!seenFp.has(lp.fingerprint) && result.posts.length < maxPosts) {
          seenFp.add(lp.fingerprint)
          result.posts.push(lp)
        }
      } else if (p.threadHref) {
        needThread.push(p)
      }
    }
    return needThread
  }
  const stop = (): boolean => Boolean(signal?.aborted) || Date.now() > deadline || result.posts.length >= maxPosts

  // 1. The task page: who is signed in, and the way to the discussion index
  const here = parseScan(await ops.scanCurrentPage(buildVoiceLearningPageScript()).catch(() => null))
  if (here?.identity) name = here.identity.name
  let index = here ? findDiscussionIndexLink(here.links, params.currentUrl) : null
  if (here) absorb(here, here.title)

  let tab: unknown | null = null
  const visited = new Set<string>()
  const load = async (url: string): Promise<VoicePageScan | null> => {
    if (stop() || result.pagesRead >= maxLoads) return null
    tab = tab ? await ops.navigateTemp(tab, url) : await ops.openTemp(url)
    if (!tab) return null
    result.pagesRead++
    visited.add(url)
    const scan = parseScan(await ops.scanTemp(tab, buildVoiceLearningPageScript(name)).catch(() => null))
    if (scan?.identity && !name) name = scan.identity.name
    return scan
  }

  try {
    let indexScan: VoicePageScan | null = null
    if (!index && params.courseUrl && /^https?:\/\//i.test(params.courseUrl)) {
      const home = await load(params.courseUrl)
      if (home) index = findDiscussionIndexLink(home.links, params.courseUrl)
    }
    if (!index) {
      result.status = 'no-discussions'
      result.reason = 'no Discussions/Forums link found for this course'
      return result
    }
    indexScan = await load(index.href)
    if (!indexScan) {
      result.status = 'failed'
      result.reason = 'the discussion list did not load'
      return result
    }
    if (!name) {
      result.status = 'no-identity'
      result.reason = "couldn't tell which name is yours from the page (no account/avatar label)"
      return result
    }
    result.identityFound = true
    const indexUrl = /^https?:\/\//i.test(indexScan.url || '') ? indexScan.url : index.href
    const topics = pickTopicLinks(indexScan.links, indexUrl, { skipUrls: [params.currentUrl], max: 10 })
    onLog?.(
      'info',
      `[Voice] Discussion list has ${topics.length} topic(s)${topics.some((t) => t.mentionsMe) ? ` (${topics.filter((t) => t.mentionsMe).length} show your name)` : ''} — looking for your past posts`
    )
    const threadQueue: Array<{ href: string; title: string }> = []
    // Own posts on the index itself (some portals show posts inline)
    for (const p of absorb(indexScan, '')) threadQueue.push({ href: p.threadHref, title: p.title })

    for (const t of topics) {
      if (stop() || result.pagesRead >= maxLoads) break
      // Visit queued threads first (they are certain hits)
      while (threadQueue.length && !stop() && result.pagesRead < maxLoads) {
        const th = threadQueue.shift()!
        if (visited.has(th.href)) continue
        const ts = await load(th.href)
        if (ts) absorb(ts, th.title)
      }
      if (stop() || visited.has(t.href)) continue
      const ts = await load(t.href)
      if (!ts) continue
      result.topicsVisited++
      for (const p of absorb(ts, t.text)) {
        if (!visited.has(p.threadHref) && isReadOnlyLink({ text: p.title || 'thread', href: p.threadHref })) {
          threadQueue.push({ href: p.threadHref, title: p.title || t.text })
        }
      }
    }
    while (threadQueue.length && !stop() && result.pagesRead < maxLoads) {
      const th = threadQueue.shift()!
      if (visited.has(th.href)) continue
      const ts = await load(th.href)
      if (ts) absorb(ts, th.title)
    }
    result.status = result.posts.length ? 'learned' : 'none-found'
    result.reason = result.posts.length
      ? `found ${result.posts.length} of your past post(s)`
      : `no posts by you found in ${result.topicsVisited} topic(s)`
    return result
  } catch (err) {
    result.status = result.posts.length ? 'learned' : 'failed'
    result.reason = `lookup stopped: ${err instanceof Error ? err.message.slice(0, 100) : String(err).slice(0, 100)}`
    return result
  } finally {
    if (tab) await ops.closeTemp(tab).catch(() => undefined)
  }
}
