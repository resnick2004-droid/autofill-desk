/**
 * The generic course reader: a `CourseSource` for a portal no connector serves. It reads the
 * course's table of contents through the browser, as a student would see it, and hands it on as
 * the same `CourseTree` the connectors give, so the course-first selection runs on every portal
 * and the click-navigation lookup (portal/fallback/reactive-grounding.ts) is only the last resort.
 *
 * No site knowledge and no words: what a table of contents is, and what may be clicked in it, is
 * decided by structure in the page script (page-scripts/src/course/outline.ts — read its safety
 * rule). This file only walks what that script lists.
 *
 * Read-only throughout:
 *  - the course is opened in a NEW tab, never in the tab the student's work is on, and every tab
 *    opened here is closed again, also when the read is stopped or fails;
 *  - the only clicks are on entries the page script itself lists as table-of-contents entries
 *    (`courseOutlineOpen` re-reads the page and refuses anything else);
 *  - documents are fetched with GET, pages are opened and read, nothing is typed.
 *
 * How the tree is made:
 *  - a table of contents made of script-driven entries (the largest one on the page): each entry
 *    is a unit; it is clicked once and the links that appear are its items — the links inside what
 *    the entry opens, and the links the page shows after the click that it did not show before
 *    (links that are there in every state are the page's furniture). Entries that appear under a
 *    unit when it is opened are its sub-units, one level deep;
 *  - no such table of contents: the page's headings, each with the links under it;
 *  - fewer than two units, or no unit with anything in it: null, and the caller falls back.
 */
import { createHash } from 'node:crypto'
import { PAGE_COURSE_OUTLINE, PAGE_COURSE_OUTLINE_OPEN } from '../../browser/page-bundle.generated'
import { pageScriptCall } from '../../browser/page-script-call'
import type { BrowserTabTarget } from '../../browser/types'
import { redactUrlForTrace } from '../../flight-recorder'
import type { GroundingBrowser } from '../fallback/grounding-browser'
import {
  buildWholeMaterialPageScript,
  extractPdfViaViewer,
  fetchAttachmentBytes,
  findCourseIndexLink,
  isDocumentLink,
  resolveMaterialPageContent,
  type MaterialPageRead
} from '../fallback/reactive-grounding'
import { buildPortalScoutScript } from '../mission/page-scripts'
import { actWithTicket, gateReadingWalkControl } from '../safety/persist-gate'
import type { PortalScoutSnapshot } from '../types'
import type { CourseActivityKind, CourseItemContent, CourseLink, CourseNode, CourseNodeKind, CourseSource, CourseSourceContext, CourseTree, DocumentText } from './course-source'

export const OUTLINE_SOURCE_ID = 'outline'

export const OUTLINE_LIMITS = {
  /** Units read from one table of contents. */
  maxUnits: 40,
  /** Clicks made in one read of a course (units and sub-units together). */
  maxClicks: 60,
  /** Sub-units opened under one unit. */
  maxSubUnits: 12,
  /** Items kept under one unit. */
  maxItemsPerUnit: 80,
  /** After a click: reads of the page while waiting for what it reveals, and the wait before each. */
  polls: 6,
  pollMs: 900,
  openTimeoutMs: 25_000
} as const

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The page scripts and what they return
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface OutlineLinkRead {
  text: string
  href: string
}

export interface OutlineEntryRead {
  text: string
  selected: boolean
  expanded?: boolean
  /** The entry is a link to an address: never clicked, what it holds is read where it stands. */
  navigates?: boolean
  level: number
  links: OutlineLinkRead[]
}

export interface OutlineGroupRead {
  kind: 'list' | 'tree'
  entries: OutlineEntryRead[]
}

export interface OutlineSectionRead {
  heading: string
  level: number
  links: OutlineLinkRead[]
}

/** What `courseOutline()` returns (page-scripts/src/course/outline.ts). */
export interface CourseOutlineRead {
  url: string
  title: string
  hasPassword: boolean
  groups: OutlineGroupRead[]
  sections: OutlineSectionRead[]
}

/** Reads the page's tables of contents and headed link lists. Reads only. */
export function buildCourseOutlineScript(): string {
  return pageScriptCall(PAGE_COURSE_OUTLINE)
}

/** Clicks one entry `buildCourseOutlineScript()` listed: `clicked`, or `missing` when it is not there as read. */
export function buildCourseOutlineOpenScript(args: { group: number; index: number; text: string }): string {
  return pageScriptCall(PAGE_COURSE_OUTLINE_OPEN, { group: args.group, index: args.index, text: args.text })
}

function linksOf(raw: unknown): OutlineLinkRead[] {
  if (!Array.isArray(raw)) return []
  const out: OutlineLinkRead[] = []
  for (const l of raw as Array<{ text?: unknown; href?: unknown }>) {
    const href = typeof l?.href === 'string' ? l.href : ''
    const text = typeof l?.text === 'string' ? l.text.replace(/\s+/g, ' ').trim() : ''
    if (text && /^https?:\/\//i.test(href)) out.push({ text, href })
  }
  return out
}

/** The outline script's answer as typed data; null when it is not one. */
export function parseCourseOutline(raw: string): CourseOutlineRead | null {
  let j: { url?: unknown; title?: unknown; hasPassword?: unknown; groups?: unknown; sections?: unknown }
  try {
    j = JSON.parse(raw) as typeof j
  } catch {
    return null
  }
  if (!j || typeof j !== 'object' || !Array.isArray(j.groups) || !Array.isArray(j.sections)) return null
  const groups: OutlineGroupRead[] = (j.groups as Array<{ kind?: unknown; entries?: unknown }>).map((g) => ({
    kind: g?.kind === 'tree' ? 'tree' : 'list',
    entries: (Array.isArray(g?.entries) ? (g.entries as Array<Record<string, unknown>>) : [])
      .filter((e) => typeof e?.text === 'string' && e.text)
      .map((e) => ({
        text: String(e.text),
        selected: e.selected === true,
        ...(typeof e.expanded === 'boolean' ? { expanded: e.expanded } : {}),
        ...(e.navigates === true ? { navigates: true } : {}),
        level: Number.isFinite(Number(e.level)) ? Math.max(0, Math.floor(Number(e.level))) : 0,
        links: linksOf(e.links)
      }))
  }))
  const sections: OutlineSectionRead[] = (j.sections as Array<Record<string, unknown>>).map((s) => ({
    heading: typeof s?.heading === 'string' ? s.heading : '',
    level: Number.isFinite(Number(s?.level)) ? Math.max(0, Math.floor(Number(s.level))) : 0,
    links: linksOf(s?.links)
  }))
  return { url: String(j.url || ''), title: String(j.title || ''), hasPassword: j.hasPassword === true, groups, sections }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// From what was read to a tree (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A unit as read, before it has ids: its title, the links that are its items, its sub-units. */
export interface OutlineUnitDraft {
  title: string
  links: OutlineLinkRead[]
  children: OutlineUnitDraft[]
}

export interface OutlineDraft {
  /** Links that belong to the course and to no unit. */
  top: OutlineLinkRead[]
  units: OutlineUnitDraft[]
}

const hrefKey = (href: string): string => (href || '').split('#')[0]

function originOf(url: string | undefined): string {
  try {
    return new URL(url || '').origin
  } catch {
    return ''
  }
}

const shortHash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12)

const titleKey = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

/** A file's name from its address, when the address ends in one. */
function fileNameOf(href: string): string {
  try {
    const last = decodeURIComponent(new URL(href).pathname.split('/').filter(Boolean).pop() || '')
    return /\.[a-z0-9]{2,5}$/i.test(last) ? last : ''
  } catch {
    return ''
  }
}

/**
 * The headings of a server-rendered course page as units. The unit level is the heading level
 * most of the link-holding sections have (the higher heading on a tie); deeper headings with links
 * are sub-units of the unit they stand in; links above the units belong to the course.
 */
export function outlineDraftFromSections(sections: OutlineSectionRead[]): OutlineDraft | null {
  const count = new Map<number, number>()
  for (const s of sections) if (s.heading && s.level > 0 && s.links.length > 0) count.set(s.level, (count.get(s.level) ?? 0) + 1)
  if (count.size === 0) return null
  const unitLevel = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]
  const draft: OutlineDraft = { top: [], units: [] }
  let unit: OutlineUnitDraft | null = null
  for (const s of sections) {
    if (s.level < unitLevel) {
      unit = null
      draft.top.push(...s.links)
    } else if (s.level === unitLevel) {
      unit = { title: s.heading, links: [...s.links], children: [] }
      draft.units.push(unit)
    } else if (s.links.length > 0) {
      if (unit) unit.children.push({ title: s.heading, links: [...s.links], children: [] })
      else draft.top.push(...s.links)
    }
  }
  // A heading with nothing under it is not a unit
  draft.units = draft.units.filter((u) => u.links.length > 0 || u.children.length > 0)
  return draft
}

/**
 * Classifies an outline entry's kind from its URL path structure (universal across LMS families,
 * no site-specific lock-in). Quizzes, checklists, and LTI tool launches are marked non-readable
 * so they are never packed as teaching material or launched during reading.
 */
export function inferOutlineItemKind(url: string, onSite: boolean): { kind: CourseNodeKind; readable: boolean } {
  if (!onSite) return { kind: 'link', readable: false }
  let path = ''
  try {
    path = new URL(url).pathname.toLowerCase()
  } catch {
    path = url.toLowerCase()
  }
  if (/\/(?:quizzing|quizzes|quiz|mod\/quiz|assessments?)\b/.test(path)) {
    return { kind: 'quiz', readable: false }
  }
  if (/\/(?:lti|mod\/lti|external_tools?|checklists?|mod\/checklist)\b/.test(path)) {
    return { kind: 'tool', readable: false }
  }
  if (/\/(?:discussions?|discussion_topics|mod\/forum|forums?)\b/.test(path)) {
    return { kind: 'discussion', readable: true }
  }
  if (/\/(?:dropbox|assignments?|mod\/assign)\b/.test(path)) {
    return { kind: 'assignment', readable: true }
  }
  return { kind: 'file', readable: true }
}

const ACTIVITY_KINDS: ReadonlySet<string> = new Set<CourseActivityKind>(['assignment', 'discussion', 'quiz', 'tool', 'checklist'])
/** What a frame can say its page is: an outside tool in a frame is how a lecture shows a video or its slides. */
const FRAME_ACTIVITY_KINDS: ReadonlySet<string> = new Set<CourseActivityKind>(['assignment', 'discussion', 'quiz'])
/** A page of boxes to tick is a to-do list when it holds no more text than this for each box. */
export const CHECKLIST_TEXT_PER_BOX = 400

/**
 * What an opened entry turned out to be, when its page says it is something the student does and
 * not something that teaches. A table of contents lists a quiz, a to-do list and a reading alike,
 * and on many portals every entry has the same kind of address, so the kind is learned from the
 * page, by structure:
 *  - where it lands: the address the page ended on is an activity's by the same address rule the
 *    tree is built with, or the page shows a frame of the course's own site that is a quiz, a
 *    hand-in or a discussion (never an outside tool: that is how a lecture embeds its media);
 *  - all it holds to act on are boxes to tick, two or more, with little text beside them
 *    (`CHECKLIST_TEXT_PER_BOX`): a self-tracking list. A lecture with two switches, or a long page
 *    with one multiple-answer question, is not one.
 * null when nothing says so (a reading, a lecture page, a page with a comment box and its
 * attach button: a file input alone says nothing).
 */
export function learnedActivityOf(p: {
  /** The address the entry was opened at, and the address the page ended on. */
  url: string
  landedUrl?: string
  holds?: MaterialPageRead['holds']
  /** Characters of the page's own text. */
  textChars?: number
  courseUrl: string
}): CourseActivityKind | null {
  const site = originOf(p.courseUrl) || originOf(p.url)
  const kindAt = (u: string | undefined): string | null => (u && originOf(u) === site ? inferOutlineItemKind(u, true).kind : null)
  const landed = kindAt(p.landedUrl)
  if (landed && ACTIVITY_KINDS.has(landed)) return landed as CourseActivityKind
  const holds = p.holds
  if (!holds) return null
  for (const u of Array.isArray(holds.frames) ? holds.frames : []) {
    const kind = kindAt(u)
    if (kind && FRAME_ACTIVITY_KINDS.has(kind)) return kind as CourseActivityKind
  }
  if (holds.checkboxes >= 2 && holds.fields === 0 && (p.textChars ?? 0) <= holds.checkboxes * CHECKLIST_TEXT_PER_BOX) return 'checklist'
  return null
}

/**
 * The tree of a draft. An item's kind is read from its address alone: on the course's own site it
 * is something the portal stores (a document or a page, read by `readItem`); anywhere else it is
 * an outside address. What an entry of one address shape is — a reading, a quiz, a to-do list — is
 * learned when its page is opened (`learnedActivityOf`); the tree keeps what the walk saw. Ids are made from titles and addresses, so they are the same on every read.
 * An address listed twice is kept once, where it stands first. null with fewer than two units or
 * when no unit holds anything.
 */
export function outlineTreeFrom(p: {
  draft: OutlineDraft
  course: { name: string; courseUrl: string }
  /** The page the outline was read on (the course page or its index page). */
  pageUrl: string
  readAt: number
}): CourseTree | null {
  const { draft, course } = p
  if (draft.units.length < 2) return null
  const site = new Set([originOf(course.courseUrl), originOf(p.pageUrl)].filter(Boolean))
  const nodes: CourseNode[] = []
  const ids = new Set<string>()
  const seen = new Set<string>([hrefKey(course.courseUrl), hrefKey(p.pageUrl)])
  const uniqueId = (base: string): string => {
    let id = base
    for (let n = 2; ids.has(id); n++) id = `${base}~${n}`
    ids.add(id)
    return id
  }
  let unitItems = 0
  const addItems = (links: OutlineLinkRead[], parentId: string | null, from: number): number => {
    let order = from
    for (const l of links) {
      if (order - from >= OUTLINE_LIMITS.maxItemsPerUnit) break
      const key = hrefKey(l.href)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const onSite = site.has(originOf(key))
      const fileName = onSite ? fileNameOf(key) : ''
      const inferred = inferOutlineItemKind(key, onSite)
      nodes.push({
        id: uniqueId(`${inferred.kind}:${shortHash(key)}`),
        parentId,
        kind: inferred.kind,
        title: l.text,
        order: order++,
        url: key,
        ...(fileName ? { fileName } : {}),
        readable: inferred.readable
      })
      if (parentId) unitItems++
    }
    return order
  }
  let order = addItems(draft.top, null, 0)
  for (const u of draft.units.slice(0, OUTLINE_LIMITS.maxUnits)) {
    const id = uniqueId(`module:${shortHash(titleKey(u.title))}`)
    nodes.push({ id, parentId: null, kind: 'module', title: u.title, order: order++, readable: false })
    let inner = addItems(u.links, id, 0)
    for (const c of u.children.slice(0, OUTLINE_LIMITS.maxSubUnits)) {
      const cid = uniqueId(`module:${shortHash(`${id}\n${titleKey(c.title)}`)}`)
      nodes.push({ id: cid, parentId: id, kind: 'module', title: c.title, order: inner++, readable: false })
      addItems(c.links, cid, 0)
    }
  }
  if (unitItems === 0) return null
  return { version: 1, sourceId: OUTLINE_SOURCE_ID, courseName: course.name, courseUrl: course.courseUrl, readAt: p.readAt, nodes }
}

/** An entry of a table of contents, named so it can be found again in a later read of the page. */
interface EntryRef {
  text: string
  /** Which of the entries with this text, counted from 0 in the group's order. */
  nth: number
}

function refsOf(group: OutlineGroupRead): EntryRef[] {
  const count = new Map<string, number>()
  return group.entries.map((e) => {
    const nth = count.get(e.text) ?? 0
    count.set(e.text, nth + 1)
    return { text: e.text, nth }
  })
}

const refKey = (r: EntryRef): string => `${r.nth}\u0000${r.text}`

/** Where an entry stands in a read of the page: in the group it was in before, else in another that lists it. */
function locate(
  outline: CourseOutlineRead,
  hint: number,
  ref: EntryRef
): { group: number; index: number; entry: OutlineEntryRead } | null {
  const inGroup = (gi: number): { group: number; index: number; entry: OutlineEntryRead } | null => {
    const g = outline.groups[gi]
    if (!g) return null
    const index = refsOf(g).findIndex((r) => r.nth === ref.nth && r.text === ref.text)
    return index < 0 ? null : { group: gi, index, entry: g.entries[index] }
  }
  const first = inGroup(hint)
  if (first) return first
  for (let gi = 0; gi < outline.groups.length; gi++) {
    const hit = gi === hint ? null : inGroup(gi)
    if (hit) return hit
  }
  return null
}

/** One state of the page during the walk: who brought it about and the links it showed outside page chrome. */
interface WalkState<U> {
  owner: U | null
  links: OutlineLinkRead[]
}

/**
 * Which unit each revealed link belongs to. A link shown in every state is the page's furniture
 * and belongs to nobody. Any other link belongs to the narrowest view that showed it: of the
 * states that hold it, the one that shows the fewest links. So an entry that shows the whole
 * course at once (the contents tool's own "all units" view) owns nothing a unit shows, a unit
 * that shows its sub-units' items too leaves them to the sub-units, and on a page where every
 * click adds a panel a link is still its own click's. Between two views of one size, the one a
 * click brought about counts before the page as it opened (a page that opens on the unit viewed
 * last), and the earlier click before the later. A link only the opening page showed is the
 * course's, no unit's.
 */
export function assignRevealedLinks<U>(states: Array<WalkState<U>>): { owned: Map<U, OutlineLinkRead[]>; top: OutlineLinkRead[] } {
  const owned = new Map<U, OutlineLinkRead[]>()
  const top: OutlineLinkRead[] = []
  const sets = states.map((s) => new Set(s.links.map((l) => hrefKey(l.href))))
  const done = new Set<string>()
  for (const state of states) {
    for (const link of state.links) {
      const key = hrefKey(link.href)
      if (done.has(key)) continue
      done.add(key)
      if (sets.every((s) => s.has(key))) continue
      let at = -1
      for (let i = 0; i < sets.length; i++) {
        if (!sets[i].has(key)) continue
        if (at < 0 || sets[i].size < sets[at].size || (sets[i].size === sets[at].size && states[at].owner === null && states[i].owner !== null)) at = i
      }
      const who = states[at].owner
      if (who === null) top.push(link)
      else owned.set(who, [...(owned.get(who) || []), link])
    }
  }
  return { owned, top }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The source
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** What the walk would open, read and not clicked (`OutlineSource.look`). */
export interface OutlineLook {
  /** The page the table of contents is on, without its query string. */
  page: string
  /** How many entries each group of the page holds. */
  groups: number[]
  /** How many units the page's own headings would give. */
  sections: number
  /** The entries of the group the walk would take, in order; `top` marks the ones it opens as units. */
  entries: Array<{ text: string; level: number; top: boolean; expanded?: boolean; navigates?: boolean }>
}

export interface OutlineSource extends CourseSource {
  look(course: { courseUrl: string }, ctx: CourseSourceContext): Promise<OutlineLook | null>
}

interface WalkUnit {
  ref: EntryRef
  title: string
  /** The links inside what the entry opens, by address. */
  inside: Map<string, OutlineLinkRead>
  children: WalkUnit[]
}

export function createOutlineSource(deps: {
  browser: GroundingBrowser
  /** The tab the student's work is on: new tabs open next to it; it is never navigated. */
  tab: BrowserTabTarget
  onLog?: (level: 'info' | 'warn', msg: string) => void
}): OutlineSource {
  const { browser } = deps

  const readOutline = async (tab: BrowserTabTarget): Promise<CourseOutlineRead | null> => {
    try {
      return parseCourseOutline(await browser.read(tab, buildCourseOutlineScript()))
    } catch {
      return null
    }
  }

  const readScout = async (tab: BrowserTabTarget): Promise<PortalScoutSnapshot | null> => {
    try {
      const snap = JSON.parse(await browser.read(tab, buildPortalScoutScript())) as PortalScoutSnapshot
      return snap && Array.isArray(snap.links) ? snap : null
    } catch {
      return null
    }
  }

  /** The links a page shows outside its chrome, in its order; null when the page could not be read. */
  const shownLinks = async (tab: BrowserTabTarget): Promise<OutlineLinkRead[] | null> => {
    const snap = await readScout(tab)
    if (!snap) return null
    return snap.links.filter((l) => !l.chrome && /^https?:\/\//i.test(l.href || '') && (l.text || '').trim()).map((l) => ({ text: l.text.trim(), href: l.href }))
  }

  /**
   * Walks one table of contents: every unit opened once, in order. null when the page turned into
   * a sign-in wall or the read was stopped; else the draft of what was learned.
   */
  const walkGroup = async (
    tab: BrowserTabTarget,
    first: CourseOutlineRead,
    groupIndex: number,
    ctx: CourseSourceContext,
    log: (level: 'info' | 'warn', msg: string) => void
  ): Promise<OutlineDraft | null> => {
    const group = first.groups[groupIndex]
    const topLevel = Math.min(...group.entries.map((e) => e.level))
    const firstRefs = refsOf(group)
    /** Every top-level entry of the first read: what stands between two of them later is a sub-unit. */
    const topKeys = new Set(firstRefs.filter((_, i) => group.entries[i].level === topLevel).map(refKey))
    const units: WalkUnit[] = firstRefs
      .filter((_, i) => group.entries[i].level === topLevel)
      .slice(0, OUTLINE_LIMITS.maxUnits)
      .map((ref) => ({ ref, title: ref.text, inside: new Map(), children: [] }))
    if (units.length < 2) return null

    const baseline = await shownLinks(tab)
    const states: Array<WalkState<WalkUnit>> = baseline ? [{ owner: null, links: baseline }] : []
    let clicks = 0
    let hint = groupIndex
    let current: CourseOutlineRead | null = first
    let signedOut = false

    const keep = (unit: WalkUnit, links: OutlineLinkRead[]): void => {
      for (const l of links) if (!unit.inside.has(hrefKey(l.href))) unit.inside.set(hrefKey(l.href), l)
    }

    /** After a click: reads the page until what the click revealed is there (or the polls run out). */
    const settle = async (unit: WalkUnit, before: OutlineLinkRead[] | null, entriesBefore: number): Promise<{ links: OutlineLinkRead[] | null; outline: CourseOutlineRead | null }> => {
      const had = new Set((before || []).map((l) => hrefKey(l.href)))
      let links: OutlineLinkRead[] | null = null
      let outline: CourseOutlineRead | null = null
      for (let poll = 0; poll < OUTLINE_LIMITS.polls && !ctx.signal.aborted; poll++) {
        await browser.wait(OUTLINE_LIMITS.pollMs, ctx.signal)
        outline = await readOutline(tab)
        links = await shownLinks(tab)
        if (!outline || !links) continue
        if (outline.hasPassword) break
        const at = locate(outline, hint, unit.ref)
        const now = new Set(links.map((l) => hrefKey(l.href)))
        const changed =
          now.size !== had.size ||
          [...now].some((k) => !had.has(k)) ||
          Boolean(at && at.entry.links.length > 0) ||
          (outline.groups[at ? at.group : hint]?.entries.length ?? 0) !== entriesBefore
        if (changed && poll >= 1) break
      }
      return { links, outline }
    }

    /** Opens one unit (or sub-unit) and keeps what it shows. False when the walk has to end. */
    const visit = async (unit: WalkUnit, depth: 0 | 1): Promise<boolean> => {
      if (ctx.signal.aborted) return false
      if (!current) current = await readOutline(tab)
      if (!current) return false
      if (current.hasPassword) {
        signedOut = true
        return false
      }
      const at = locate(current, hint, unit.ref)
      if (!at) {
        // The table of contents itself is gone (a click took the tab somewhere else): the walk ends
        return units.some((u) => u !== unit && locate(current as CourseOutlineRead, hint, u.ref))
      }
      hint = at.group
      keep(unit, at.entry.links)
      // An entry that says it is open already is not clicked: a click would fold it. Nor is one
      // that is a link to an address: a click would leave the page
      if (at.entry.expanded !== true && !at.entry.navigates && clicks < OUTLINE_LIMITS.maxClicks) {
        // Read-only walk gate. The outline reader lists an entry only by structure (an item of a list of
        // at least three, outside any bar of commands, keeping no state: page-scripts/src/course/outline.ts),
        // which is what places it as a disclosure; the label rules still refuse a saving word first
        const gate = gateReadingWalkControl({ label: unit.ref.text, role: 'treeitem', evidence: 'disclosure' }, { path: 'grounding', stage: 'course-outline' })
        if (!gate.allowed) {
          log('warn', gate.reason)
          return true
        }
        clicks++
        let result = ''
        try {
          result = String((await actWithTicket(gate.ticket, () => browser.act(tab, buildCourseOutlineOpenScript({ group: at.group, index: at.index, text: unit.ref.text })))) || '')
        } catch {
          result = ''
        }
        if (result.includes('clicked')) {
          const before = states.length ? states[states.length - 1].links : null
          const settled = await settle(unit, before, current.groups[at.group].entries.length)
          if (ctx.signal.aborted) return false
          if (settled.outline?.hasPassword) {
            signedOut = true
            return false
          }
          if (settled.links) states.push({ owner: unit, links: settled.links })
          current = settled.outline
          const again = current ? locate(current, hint, unit.ref) : null
          if (again) keep(unit, again.entry.links)
        }
      }
      if (depth === 1 || !current) return true
      // Sub-units: the entries that stand between this unit and the next top-level entry, one level
      const here = locate(current, hint, unit.ref)
      if (!here) return true
      const entries = current.groups[here.group].entries
      const refs = refsOf(current.groups[here.group])
      let end = here.index + 1
      while (end < entries.length && !topKeys.has(refKey(refs[end]))) end++
      const between = refs.slice(here.index + 1, end).map((ref, i) => ({ ref, level: entries[here.index + 1 + i].level }))
      if (between.length === 0) return true
      const childLevel = Math.min(...between.map((b) => b.level))
      for (const b of between.filter((x) => x.level === childLevel).slice(0, OUTLINE_LIMITS.maxSubUnits)) {
        const child: WalkUnit = { ref: b.ref, title: b.ref.text, inside: new Map(), children: [] }
        unit.children.push(child)
        if (!(await visit(child, 1))) return false
      }
      return true
    }

    for (const unit of units) {
      if (!(await visit(unit, 0))) break
    }
    if (signedOut) {
      log('warn', 'the course turned into a sign-in page while it was read; nothing of it is used')
      return null
    }
    if (ctx.signal.aborted) return null

    // Who owns what: links inside what an entry opens are that entry's; the rest by what each click revealed
    const { owned, top } = assignRevealedLinks(states)
    const insideKeys = new Set<string>()
    const all = units.flatMap((u) => [u, ...u.children])
    for (const u of all) for (const k of u.inside.keys()) insideKeys.add(k)
    const itemsOf = (u: WalkUnit): OutlineLinkRead[] => [...u.inside.values(), ...(owned.get(u) || []).filter((l) => !insideKeys.has(hrefKey(l.href)))]
    const draftOf = (u: WalkUnit): OutlineUnitDraft => ({ title: u.title, links: itemsOf(u), children: u.children.map(draftOf) })
    const draft: OutlineDraft = { top: top.filter((l) => !insideKeys.has(hrefKey(l.href))), units: units.map(draftOf) }
    for (const u of draft.units) {
      const sub = u.children.length ? `, ${u.children.length} sub-unit(s) with ${u.children.reduce((n, c) => n + c.links.length, 0)} item(s)` : ''
      log('info', `unit "${u.title.slice(0, 60)}": ${u.links.length} item(s)${sub}`)
    }
    log('info', `table of contents walked: ${units.length} unit(s), ${clicks} click(s)`)
    return draft
  }

  type Log = (level: 'info' | 'warn', msg: string) => void
  const logFor = (ctx: CourseSourceContext): Log => (level, msg) => {
    try {
      if (ctx.onLog) ctx.onLog(level, `outline: ${msg}`)
      else deps.onLog?.(level, `[Course] outline: ${msg}`)
    } catch {
      /* a logger must never break the read */
    }
  }
  const unitSections = (o: CourseOutlineRead): number => outlineDraftFromSections(o.sections)?.units.length ?? 0
  const opener = (ctx: CourseSourceContext, opened: BrowserTabTarget[]) => async (url: string): Promise<BrowserTabTarget | null> => {
    const tab = await browser.open(deps.tab, url, ctx.signal, OUTLINE_LIMITS.openTimeoutMs).catch(() => null)
    if (tab) opened.push(tab)
    return tab
  }

  /**
   * The page the course keeps its table of contents on, opened and read: the course page itself,
   * else the page the course keeps its material on. `group` is the table of contents the walk
   * takes (-1: none, the page's headings are read instead). null when the course page could not be
   * opened or read, or asks to sign in. Nothing is clicked.
   */
  const findOutlinePage = async (
    course: { courseUrl: string },
    ctx: CourseSourceContext,
    open: (url: string) => Promise<BrowserTabTarget | null>,
    log: Log
  ): Promise<{ tab: BrowserTabTarget; outline: CourseOutlineRead; group: number } | null> => {
    if (ctx.signal.aborted) return null
    const home = await open(course.courseUrl)
    if (!home) {
      log('warn', 'the course page could not be opened')
      return null
    }
    const homeOutline = await readOutline(home)
    if (!homeOutline) {
      log('warn', 'the course page could not be read')
      return null
    }
    if (homeOutline.hasPassword) {
      log('warn', 'the course page asks to sign in')
      return null
    }
    let on = { tab: home, outline: homeOutline }
    if (homeOutline.groups.length === 0) {
      // No table of contents here: the page the course keeps its material on may hold one. That
      // page is the course's index by its role, so its headings count before this page's.
      const scout = await readScout(home)
      const index = scout ? findCourseIndexLink(scout.links, home.url || course.courseUrl) : null
      const indexTab = index && !ctx.signal.aborted ? await open(index.href) : null
      const indexOutline = indexTab ? await readOutline(indexTab) : null
      // With no table of contents on either page, the index page's headings count only when they
      // give at least as many units as this page's own (a syllabus page has headings too)
      const indexUnits = indexOutline ? unitSections(indexOutline) : 0
      if (indexTab && indexOutline && !indexOutline.hasPassword && (indexOutline.groups.length > 0 || (indexUnits >= 2 && indexUnits >= unitSections(homeOutline)))) {
        on = { tab: indexTab, outline: indexOutline }
        log('info', 'reading the table of contents on the course’s own index page')
      }
    }
    if (ctx.signal.aborted) return null
    // The largest table of contents on the page (the first of two of one size)
    let best = on.outline.groups.length > 0 ? 0 : -1
    on.outline.groups.forEach((g, i) => {
      if (g.entries.length > on.outline.groups[best].entries.length) best = i
    })
    return { ...on, group: best }
  }

  const listCourse = async (course: { name: string; courseUrl: string }, ctx: CourseSourceContext): Promise<CourseTree | null> => {
    const log = logFor(ctx)
    const opened: BrowserTabTarget[] = []
    try {
      const on = await findOutlinePage(course, ctx, opener(ctx, opened), log)
      if (!on || ctx.signal.aborted) return null

      let draft: OutlineDraft | null
      if (on.group >= 0) {
        draft = await walkGroup(on.tab, on.outline, on.group, ctx, log)
      } else {
        draft = outlineDraftFromSections(on.outline.sections)
        if (draft) for (const u of draft.units) log('info', `unit "${u.title.slice(0, 60)}": ${u.links.length} item(s) under its heading`)
      }
      if (!draft || ctx.signal.aborted) return null
      const tree = outlineTreeFrom({ draft, course, pageUrl: on.outline.url || on.tab.url || course.courseUrl, readAt: Date.now() })
      if (!tree) log('info', `no outline here (${draft.units.length} unit(s) found, or none with anything in it)`)
      return tree
    } catch (e) {
      log('warn', `reading the course's table of contents failed (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`)
      return null
    } finally {
      for (const tab of opened) await browser.close(tab).catch(() => undefined)
    }
  }

  /**
   * What `listCourse` would walk, read and not clicked: the entries of the table of contents it
   * would take, in order, and how many groups and headed units the page holds. For a look at a
   * portal before the first walk on it (dev benches). null as `findOutlinePage`.
   */
  const look = async (course: { courseUrl: string }, ctx: CourseSourceContext): Promise<OutlineLook | null> => {
    const opened: BrowserTabTarget[] = []
    try {
      const on = await findOutlinePage(course, ctx, opener(ctx, opened), logFor(ctx))
      if (!on) return null
      const group = on.group >= 0 ? on.outline.groups[on.group] : null
      const topLevel = group ? Math.min(...group.entries.map((e) => e.level)) : 0
      return {
        page: redactUrlForTrace(on.outline.url || on.tab.url || course.courseUrl),
        groups: on.outline.groups.map((g) => g.entries.length),
        sections: unitSections(on.outline),
        entries: group
          ? group.entries.map((e) => ({ text: e.text.slice(0, 60), level: e.level, top: e.level === topLevel, ...(e.expanded !== undefined ? { expanded: e.expanded } : {}), ...(e.navigates ? { navigates: true } : {}) }))
          : []
      }
    } catch {
      return null
    } finally {
      for (const tab of opened) await browser.close(tab).catch(() => undefined)
    }
  }

  /** A fetched document as text; null when it could not be fetched or what came back is a web page that is not the file. */
  const readDocumentAt = async (tab: BrowserTabTarget, url: string, name: string, ctx: CourseSourceContext, allowPage: boolean): Promise<DocumentText | null> => {
    const got = await fetchAttachmentBytes(browser, tab, url, ctx.signal)
    if (!got.ok || ctx.signal.aborted) return null
    const { fetched } = got
    const bytes = fetched.base64 ? Buffer.from(fetched.base64, 'base64') : fetched.text ? Buffer.from(fetched.text, 'utf8') : null
    if (!bytes || bytes.length === 0) return null
    const fileName = name || fileNameOf(got.url)
    // A web page in place of a document that is not one is a viewer, a sign-in or an error page
    if (!allowPage && /^text\/html\b/i.test(fetched.mime || '') && !/\.html?$/i.test(fileName)) return null
    return ctx.readDocument(bytes, fileName || fetched.mime || url, { signal: ctx.signal, baseUrl: url })
  }

  const readPage = async (tree: CourseTree, node: CourseNode, url: string, ctx: CourseSourceContext): Promise<CourseItemContent | null> => {
    const tab = await browser.open(deps.tab, url, ctx.signal, OUTLINE_LIMITS.openTimeoutMs).catch(() => null)
    if (!tab) return null
    try {
      let page: MaterialPageRead | null = null
      try {
        page = JSON.parse(await browser.read(tab, buildWholeMaterialPageScript())) as MaterialPageRead
      } catch {
        page = null
      }
      if (!page || ctx.signal.aborted) return null
      // A password box on the page is a sign-in wall only when it is shown (shared/shown.ts)
      if (page.hasPassword && (await readOutline(tab))?.hasPassword !== false) {
        ctx.onLog?.('warn', `outline: "${node.title.slice(0, 60)}" asks to sign in — ${redactUrlForTrace(url)}`)
        return null
      }
      const content = await resolveMaterialPageContent<DocumentText>({
        page,
        pageUrl: url,
        fetchDocument: (docUrl) => readDocumentAt(tab, docUrl, '', ctx, true),
        readViaViewer: (docUrl) => extractPdfViaViewer(browser, tab, docUrl, ctx.signal),
        // The page is handed on as it is: whether its text is material is the caller's to say
        minPageTextChars: 1
      })
      if (ctx.signal.aborted) return null
      const links: CourseLink[] = (page.docLinks || []).filter((l) => /^https?:\/\//i.test(l.href || '')).map((l) => ({ text: l.text, href: l.href }))
      if (content.document) return { nodeId: node.id, doc: content.document }
      // What the entry is was not known from the table of contents: the opened page says it
      const activity = learnedActivityOf({ url, landedUrl: page.url, holds: page.holds, textChars: (page.bodyText || '').length, courseUrl: tree.courseUrl })
      const text = content.text
      const doc: DocumentText = {
        text,
        quality: text.trim() ? 'text' : 'empty',
        kind: content.part === 'viewer' ? 'pdf' : 'html',
        byteLength: Buffer.byteLength(text, 'utf8'),
        ...(content.part !== 'viewer' && links.length ? { links } : {})
      }
      return { nodeId: node.id, doc, ...(activity ? { activity } : {}) }
    } finally {
      await browser.close(tab).catch(() => undefined)
    }
  }

  /** One read at a time: each opens a tab of its own. */
  let queue: Promise<unknown> = Promise.resolve()

  const readItemNow = async (tree: CourseTree, node: CourseNode, ctx: CourseSourceContext): Promise<CourseItemContent | null> => {
    const url = node.url || ''
    if (!node.readable || !/^https?:\/\//i.test(url) || ctx.signal.aborted) return null
    try {
      // A stored document: fetched with the student's session from a tab on its own site. An
      // address on the course's own site is asked the same way first: it can answer with a file
      // whatever it is called, and a page that answers is then opened and read as a page
      if (isDocumentLink(url) || originOf(url) === originOf(tree.courseUrl)) {
        let via: BrowserTabTarget | null = deps.tab
        let own: BrowserTabTarget | null = null
        if (originOf(deps.tab.url) !== originOf(url) && originOf(url) === originOf(tree.courseUrl)) {
          own = await browser.open(deps.tab, tree.courseUrl, ctx.signal, OUTLINE_LIMITS.openTimeoutMs).catch(() => null)
          via = own
        }
        try {
          const doc = via ? await readDocumentAt(via, url, node.fileName || '', ctx, false) : null
          if (ctx.signal.aborted) return null
          if (doc) return { nodeId: node.id, doc }
        } finally {
          if (own) await browser.close(own).catch(() => undefined)
        }
      }
      // A page of the portal (or a document that answered with one): opened and read
      return await readPage(tree, node, url, ctx)
    } catch (e) {
      ctx.onLog?.('warn', `outline: "${node.title.slice(0, 60)}" could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`)
      return null
    }
  }

  return {
    id: OUTLINE_SOURCE_ID,
    canServe: (courseUrl) => /^https?:\/\//i.test(courseUrl || ''),
    listCourse,
    look,
    readItem: (tree, node, ctx) => {
      if (ctx.signal.aborted) return Promise.resolve(null)
      const run = queue.then(() => readItemNow(tree, node, ctx))
      queue = run.catch(() => undefined)
      // Honor cancellation immediately even if a long document/OCR read is currently in flight
      return new Promise<CourseItemContent | null>((resolve, reject) => {
        if (ctx.signal.aborted) {
          resolve(null)
          return
        }
        const onAbort = (): void => resolve(null)
        ctx.signal.addEventListener('abort', onAbort, { once: true })
        run.then(
          (val) => {
            ctx.signal.removeEventListener('abort', onAbort)
            resolve(ctx.signal.aborted ? null : val)
          },
          (err) => {
            ctx.signal.removeEventListener('abort', onAbort)
            if (ctx.signal.aborted) resolve(null)
            else reject(err)
          }
        )
      })
    }
  }
}
