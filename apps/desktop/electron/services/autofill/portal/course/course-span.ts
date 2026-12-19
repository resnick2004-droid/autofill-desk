/**
 * Course-span grounding: prompts about the WHOLE course ("What was your biggest takeaway from this
 * course?", "Reflect on what you learned this semester") need lecture/reading content from across the
 * term, not the syllabus and to-do lists. Pure helpers (no browser, no API calls):
 *
 *  - detectCourseWideScope: does the prompt ask about the course as a whole? (language signals)
 *  - isAdministrativeSource: syllabus, to-do/checklists, announcements, guidelines, instructions —
 *    useful framing, but never a specific course reference.
 *  - assessCourseSpanCoverage: are there enough content sources spread over enough units?
 *  - selectCourseSpanLinks / rankCourseSpanNavEntries: which lecture/reading pages (or TOC folders)
 *    to open so the picks spread across the term instead of clustering in one week.
 *  - orderCourseSpanSnippets: what goes into the model's reference context, content first.
 *
 * Universal by construction: unit numbering words (week/module/unit/lesson/chapter…), material words
 * (lecture/slides/reading…) and administrative words are the same on every LMS.
 */

import type { CourseContextSnippet, CourseContextSourceKind } from '../course-model/source-store'
import type { PortalScoutLink } from '../types'
import { isPortalReminderAddress, isPortalStoredFile } from './connectors/portal-addresses'
import { STUDENT_NOTES_SOURCE_KIND } from './course-source'

// ── Scope ───────────────────────────────────────────────────────────────────────────────────────

const COURSE_NOUN = '(?:course|class|semester|term|quarter|module\\s+series)'
const COURSE_WIDE_PATTERNS: RegExp[] = [
  // "throughout the semester", "over the course of the term", "across this course"
  new RegExp(`\\b(?:throughout|across|over(?:\\s+the\\s+course\\s+of)?|during)\\s+(?:the|this|our)\\s+(?:entire\\s+|whole\\s+)?${COURSE_NOUN}\\b`, 'i'),
  // "so far in this course", "since the start of the semester"
  new RegExp(`\\bso\\s+far\\s+(?:in|this)\\s+(?:the\\s+|this\\s+|our\\s+)?${COURSE_NOUN}\\b`, 'i'),
  new RegExp(`\\bsince\\s+the\\s+(?:start|beginning)\\s+of\\s+(?:the|this|our)\\s+${COURSE_NOUN}\\b`, 'i'),
  // "biggest takeaway from this course", "what you learned in this class", "favorite topic this semester"
  new RegExp(
    `\\b(?:takeaways?|learn(?:ed|t|ing)?|lessons?|insights?|favou?rite|enjoy(?:ed)?|stood\\s+out|surpris(?:ed|ing)|valuable|useful|important|interesting|impactful|memorable|changed|reflect(?:ion)?)\\b[^.?!\\n]{0,60}\\b(?:from|in|of|about|during|this|the|our)\\s+(?:this\\s+|the\\s+|our\\s+|entire\\s+|whole\\s+)?${COURSE_NOUN}\\b`,
    'i'
  ),
  // "What topic from this term…", "one concept from the course…", "which reading in this class…"
  new RegExp(
    `\\b(?:which|what|one|two|three|a|any)\\s+(?:topics?|concepts?|ideas?|lessons?|readings?|lectures?|parts?|things?|units?|modules?)\\s+(?:from|in|of|during)\\s+(?:this|the|our)\\s+${COURSE_NOUN}\\b`,
    'i'
  ),
  // "the entire course", "the whole semester"
  new RegExp(`\\b(?:the|this|our)\\s+(?:entire|whole)\\s+${COURSE_NOUN}\\b`, 'i'),
  // "topics/concepts we covered", "ideas we've discussed"
  /\b(?:topics?|concepts?|ideas?|theories|readings|lectures|units|modules)\s+(?:that\s+)?(?:we(?:'ve|\s+have)?|you(?:'ve|\s+have)?)\s+(?:covered|discussed|learned|studied|explored|read)\b/i,
  // "course reflection", "end-of-semester reflection", "looking back on the course"
  new RegExp(`\\b(?:${COURSE_NOUN}|end[-\\s]of[-\\s](?:the[-\\s])?${COURSE_NOUN})\\s+(?:reflection|review|wrap[-\\s]?up|recap)\\b`, 'i'),
  new RegExp(`\\blooking\\s+back\\s+(?:on|at|over)\\s+(?:the|this|our)\\s+${COURSE_NOUN}\\b`, 'i')
]

export interface CourseScope {
  courseWide: boolean
  /** The phrase that decided it (for logs). */
  phrase?: string
}

/** True when the prompt asks about the course as a whole rather than one reading/week. Pure. */
export function detectCourseWideScope(text: string): CourseScope {
  const hay = (text || '').replace(/\s+/g, ' ').slice(0, 6000)
  for (const re of COURSE_WIDE_PATTERNS) {
    const m = hay.match(re)
    if (m) return { courseWide: true, phrase: m[0].slice(0, 80) }
  }
  return { courseWide: false }
}

// ── Source classes ──────────────────────────────────────────────────────────────────────────────

const ADMIN_TITLE_RE =
  /\b(?:syllabus|to[-\s]?do(?:\s+list)?|checklists?|announcements?|welcome|getting\s+started|start\s+here|orientation|course\s+(?:schedule|calendar|policies|policy|overview|information|info|outline|expectations)|calendar|office\s+hours|guidelines?|instructions?|rubrics?|grading|due\s+dates?|(?:late(?:\s+(?:work|submission))?|attendance|grading|class(?:room)?|academic\s+(?:honesty|integrity)|make-?up|ai|technology)\s+polic(?:y|ies)|dropbox|submission|assignments?|homework|discussion\s+(?:board|post|question|forum)|question\s+of\s+the\s+week|quiz(?:zes)?|exam\s+(?:info|schedule|review\s+sheet))\b/i
/** Checklist widgets ("3 of 5 items complete") and due-date lists read as admin whatever their title. */
const ADMIN_EXCERPT_RE = /\b\d+\s+of\s+\d+\s+(?:checklist\s+)?items?\s+complete\b|\bchecklist\s+items?\b/i

/**
 * Course-administration material: the syllabus, to-do lists, announcements, guidelines, instructions,
 * rubrics. It frames the work but is not a specific course reference ("as the syllabus says" is not
 * specificity). Lecture pages, slides, readings and transcripts are content. Pure.
 */
export function isAdministrativeSource(s: { title: string; sourceKind?: string; excerpt?: string }): boolean {
  if (s.sourceKind === 'syllabus' || s.sourceKind === 'rubric' || s.sourceKind === STUDENT_NOTES_SOURCE_KIND) return true
  if (s.sourceKind === 'local-file') return false
  if (ADMIN_TITLE_RE.test(s.title || '')) {
    // "Week 3 Lecture: Grading Systems in Tourism" names a topic; admin words only decide when no
    // material word precedes them.
    const t = (s.title || '').toLowerCase()
    const material = t.search(/\b(?:lecture|slides?|reading|chapter|notes|transcript|article|lesson)\b/)
    const admin = t.search(ADMIN_TITLE_RE)
    if (material < 0 || admin < material) return true
    // "Lecture Video and Project Guidelines" — material word first but the page is about logistics
    if (/\b(?:project|assignment|exam|paper)\s+(?:guidelines?|instructions?)\b/i.test(t)) return true
  }
  if (s.excerpt && ADMIN_EXCERPT_RE.test(s.excerpt.slice(0, 1200))) return true
  return false
}

const UNIT_LABEL_RE = /\b(?:week|wk|module|unit|lesson|chapter|ch\.?|lecture|session|topic|part)\s*#?\s*(\d{1,2})\b/i

/** The unit number a label names ("Week 7: Carrying Capacity" → 7), or null. Pure. */
export function unitNumberOf(label: string): number | null {
  const m = (label || '').match(UNIT_LABEL_RE)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null
}

// ── Coverage ────────────────────────────────────────────────────────────────────────────────────

/** Content sources needed (and distinct units they must span) before a course-wide prompt is covered. */
export const COURSE_SPAN_MIN_SOURCES = 3
export const COURSE_SPAN_MIN_UNITS = 3
/**
 * …and the text they hold in total. Lecture pages are often short shells around a video and a linked
 * deck (live 2026-12-10: five ~700-char pages); counting them alone would stop the lookup before any
 * deck or reading was read.
 */
export const COURSE_SPAN_MIN_CHARS = 6000
/**
 * A lecture page shorter than this is a shell around a video and a linked deck: it doesn't cover its
 * week. Live run 11 (2026-12-10): nine ~600–700-char pages cached in earlier runs counted as nine
 * covered weeks, so the decks they link were never read and the post filled gaps from general
 * knowledge. A thin page may be opened again to read the deck it links.
 */
export const THIN_LECTURE_CHARS = 1500

/** True for a saved lecture/reading page too short to stand for its week's material. Pure. */
export function isThinLectureShell(s: { title: string; sourceKind?: string; excerpt?: string }): boolean {
  if (s.sourceKind === 'transcript' || s.sourceKind === 'local-file') return false
  if (isAdministrativeSource(s)) return false
  return (s.excerpt || '').length < THIN_LECTURE_CHARS
}

/** Pages a course-span lookup opens at most (each is one navigation; never a crawl). */
export const MAX_COURSE_SPAN_TARGETS = 4

export interface CourseSpanCoverage {
  sufficient: boolean
  contentCount: number
  adminCount: number
  units: number[]
  /** Weeks with only a thin lecture page saved (not counted in `units`; worth opening again) */
  thinUnits: number[]
  reason: string
}

type SnippetLike = Pick<CourseContextSnippet, 'title' | 'sourceKind' | 'excerpt'>

export function assessCourseSpanCoverage(snippets: SnippetLike[]): CourseSpanCoverage {
  const content = snippets.filter((s) => !isAdministrativeSource(s))
  const unitsOf = (list: SnippetLike[]): number[] =>
    [...new Set(list.map((s) => unitNumberOf(s.title)).filter((n): n is number => n !== null))].sort((a, b) => a - b)
  // A week counts as covered only by substantive material, not a thin page around a deck
  const units = unitsOf(content.filter((s) => !isThinLectureShell(s)))
  const thinUnits = unitsOf(content.filter((s) => isThinLectureShell(s))).filter((u) => !units.includes(u))
  const adminCount = snippets.length - content.length
  const substantive = content.filter((s) => !isThinLectureShell(s))
  // Unnumbered courses (no "Week N" titles at all) count sources only
  const spreadOk =
    units.length >= COURSE_SPAN_MIN_UNITS ||
    (unitsOf(content).length === 0 && substantive.length >= COURSE_SPAN_MIN_SOURCES + 1)
  const chars = content.reduce((n, s) => n + (s.excerpt || '').length, 0)
  const sufficient = substantive.length >= COURSE_SPAN_MIN_SOURCES && spreadOk && chars >= COURSE_SPAN_MIN_CHARS
  return {
    sufficient,
    contentCount: content.length,
    adminCount,
    units,
    thinUnits,
    reason: sufficient
      ? `${substantive.length} lecture/reading source(s) across ${units.length || 'several'} unit(s)`
      : content.length >= COURSE_SPAN_MIN_SOURCES && spreadOk
        ? `${content.length} lecture/reading page(s) saved but only ${chars} characters of material (short lecture pages, no decks or readings yet)`
        : thinUnits.length >= COURSE_SPAN_MIN_UNITS && units.length < COURSE_SPAN_MIN_UNITS
          ? `${thinUnits.length} week(s) saved only as short lecture pages (${thinUnits.map((u) => `#${u}`).join(', ')}) — their slides/readings not read yet`
          : `only ${content.length} lecture/reading source(s)${units.length ? ` (${units.map((u) => `#${u}`).join(', ')})` : ''} and ${adminCount} admin page(s) saved`
  }
}

/**
 * Picks up to `want` units from `available`, spread evenly over the term (early, middle, late),
 * skipping ones already covered. Pure.
 */
export function pickSpreadUnits(available: number[], covered: Iterable<number>, want: number): number[] {
  const have = new Set(covered)
  const pool = [...new Set(available)].filter((u) => !have.has(u)).sort((a, b) => a - b)
  if (want <= 0 || pool.length === 0) return []
  if (pool.length <= want) return pool
  const out: number[] = []
  for (let i = 0; i < want; i++) {
    const idx = Math.min(pool.length - 1, Math.floor(((i + 0.5) * pool.length) / want))
    if (!out.includes(pool[idx])) out.push(pool[idx])
  }
  return out
}

// ── Link / TOC selection ────────────────────────────────────────────────────────────────────────

const CONTENT_LABEL_RE =
  /\b(?:lectures?|slides?|notes|readings?|chapters?|lessons?|videos?|presentations?|powerpoint|transcripts?|articles?|handouts?|case\s+stud(?:y|ies))\b/i
const NAV_ONLY_LABEL_RE =
  /^(?:home|course\s*home|content|modules?|files|grades|calendar|classlist|discussions?|quizzes|assignments|announcements|people|syllabus|table\s+of\s+contents|bookmarks|course\s+schedule|upcoming\s+events)$/i
// External-tool launches (LTI) are tools and graded activities (video assignments, publisher homework), not lecture text
const STUB_URL_RE = /\/(?:calendar|events?|quizzes?|discussions?|grades|lti|framedlaunch)\b|[?&]event_?id=/i
const DOC_URL_RE = /\.(?:pdf|pptx?|docx?)(?:$|[?#])|\/(?:files\/\d+|attachments?\/|download\b)/i

export interface CourseSpanTarget {
  link: PortalScoutLink
  unit: number | null
  score: number
  kind: CourseContextSourceKind
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/**
 * Lecture/reading links worth opening for a course-wide prompt, spread across uncovered units
 * (best link per unit). `isCached` skips material already saved. Pure.
 */
export function selectCourseSpanLinks(params: {
  links: PortalScoutLink[]
  pageUrl: string
  coveredUnits: Iterable<number>
  isCached: (href: string) => boolean
  limit?: number
  selfUrls?: string[]
}): CourseSpanTarget[] {
  const limit = params.limit ?? MAX_COURSE_SPAN_TARGETS
  const self = new Set([params.pageUrl, ...(params.selfUrls ?? [])].map((u) => (u || '').split('#')[0].replace(/\/+$/, '')).filter(Boolean))
  const byHref = new Map<string, CourseSpanTarget>()
  for (const link of params.links) {
    const href = (link.href || '').trim()
    const label = (link.text || '').replace(/\s+/g, ' ').trim()
    if (!href || !label || !/^https?:\/\//i.test(href)) continue
    const clean = href.split('#')[0].replace(/\/+$/, '')
    if (self.has(clean) || byHref.has(clean)) continue
    if (params.pageUrl && !sameOrigin(href, params.pageUrl)) continue
    if (NAV_ONLY_LABEL_RE.test(label) || STUB_URL_RE.test(href) || isPortalReminderAddress(href)) continue
    if (isAdministrativeSource({ title: label })) continue
    if (params.isCached(href)) continue
    const isDoc = DOC_URL_RE.test(href) || isPortalStoredFile(href)
    if (!CONTENT_LABEL_RE.test(label) && !isDoc) continue
    let score = 1
    if (isDoc) score += 2
    if (/\b(?:slides?|lecture\s+notes|powerpoint|presentation)\b/i.test(label)) score += 1.5
    else if (/\blecture\b/i.test(label)) score += 1
    if (/\b(?:readings?|chapters?|articles?|case\s+stud)/i.test(label)) score += 1
    if (/\bvideo\b/i.test(label) && !/\b(?:slides?|notes|transcript)\b/i.test(label) && !isDoc) score -= 0.5
    const kind: CourseContextSourceKind = /\btranscript\b/i.test(label)
      ? 'transcript'
      : /\.pptx?(?:$|[?#])|\b(?:slides?|powerpoint|presentation)\b/i.test(`${label} ${href}`)
        ? 'slides'
        : 'reading'
    byHref.set(clean, { link, unit: unitNumberOf(label), score, kind })
  }
  const all = [...byHref.values()]
  const bestPerUnit = new Map<number, CourseSpanTarget>()
  for (const t of all) {
    if (t.unit === null) continue
    const prev = bestPerUnit.get(t.unit)
    if (!prev || t.score > prev.score) bestPerUnit.set(t.unit, t)
  }
  const spread = pickSpreadUnits([...bestPerUnit.keys()], params.coveredUnits, limit)
  const out: CourseSpanTarget[] = spread.map((u) => bestPerUnit.get(u)!).filter(Boolean)
  // Unnumbered material fills any slots left (courses organised by topic, not by week)
  if (out.length < limit) {
    const rest = all.filter((t) => t.unit === null).sort((a, b) => b.score - a.score)
    out.push(...rest.slice(0, limit - out.length))
  }
  return out.slice(0, limit)
}

export interface NavEntryLike {
  text: string
  selected?: boolean
}

/**
 * Script-driven table-of-contents entries (folders such as "Week 7: Carrying Capacity") to expand for
 * a course-wide prompt: numbered, non-admin entries for uncovered units, in spread order. Pure.
 */
export function rankCourseSpanNavEntries<T extends NavEntryLike>(
  entries: T[],
  coveredUnits: Iterable<number>,
  alreadyClicked: Set<string>,
  want = MAX_COURSE_SPAN_TARGETS
): T[] {
  const byUnit = new Map<number, T>()
  for (const e of entries) {
    const label = (e.text || '').replace(/\s+/g, ' ').trim()
    if (!label || alreadyClicked.has(label.toLowerCase())) continue
    if (isAdministrativeSource({ title: label })) continue
    const unit = unitNumberOf(label)
    if (unit === null) continue
    const prev = byUnit.get(unit)
    // Prefer the folder-like entry ("Week 7", "Week 7: Topic") over a topic inside it
    if (!prev || label.length < (prev.text || '').length) byUnit.set(unit, e)
  }
  return pickSpreadUnits([...byUnit.keys()], coveredUnits, want).map((u) => byUnit.get(u)!).filter(Boolean)
}

/**
 * Stateful ranker for a multi-click table-of-contents expansion: the spread is planned ONCE from the
 * first listing (e.g. Weeks 4, 8, 11, 15) and followed click by click. Re-ranking after every click
 * would re-spread over what's left and walk the term week by week (live 2026-12-10: 4, 5, 6, 7).
 * When the plan runs out (a planned week had no lecture), it falls back to a fresh spread.
 */
export function createCourseSpanNavPlanner<T extends NavEntryLike>(
  coveredUnits: Iterable<number>,
  want = MAX_COURSE_SPAN_TARGETS
): (entries: T[], alreadyClicked: Set<string>) => T[] {
  const covered = [...coveredUnits]
  const key = (t: string): string => (t || '').replace(/\s+/g, ' ').trim().toLowerCase()
  let plan: string[] | null = null
  return (entries, alreadyClicked) => {
    if (!plan) plan = rankCourseSpanNavEntries(entries, covered, alreadyClicked, want).map((e) => key(e.text))
    const byKey = new Map(entries.map((e) => [key(e.text), e] as const))
    const next = plan.filter((k) => !alreadyClicked.has(k) && byKey.has(k)).map((k) => byKey.get(k)!)
    if (next.length > 0) return next
    const clickedUnits = [...alreadyClicked].map((t) => unitNumberOf(t)).filter((n): n is number => n !== null)
    return rankCourseSpanNavEntries(entries, [...covered, ...clickedUnits], alreadyClicked, want)
  }
}

// ── Reference context ───────────────────────────────────────────────────────────────────────────

/**
 * Order for a course-wide prompt's reference context: content sources spread across units (in unit
 * order), then unnumbered content, then the syllabus (its schedule names each week's topic). To-do
 * lists, announcements and project instructions are left out — they crowd out real material. Pure.
 */
export function orderCourseSpanSnippets<T extends SnippetLike>(snippets: T[], maxSources = 6): T[] {
  const content = snippets.filter((s) => !isAdministrativeSource(s))
  const numbered = content
    .map((s) => ({ s, unit: unitNumberOf(s.title) }))
    .filter((x): x is { s: T; unit: number } => x.unit !== null)
  const perUnit = new Map<number, T>()
  for (const { s, unit } of numbered) {
    const prev = perUnit.get(unit)
    if (!prev || s.excerpt.length > prev.excerpt.length) perUnit.set(unit, s)
  }
  const spreadUnits = pickSpreadUnits([...perUnit.keys()], [], Math.max(0, maxSources - 1)).sort((a, b) => a - b)
  const out: T[] = spreadUnits.map((u) => perUnit.get(u)!)
  for (const s of content) {
    if (out.length >= maxSources - 1) break
    if (!out.includes(s) && unitNumberOf(s.title) === null) out.push(s)
  }
  const syllabus = snippets.find((s) => s.sourceKind === 'syllabus')
  if (syllabus && out.length < maxSources) out.push(syllabus)
  return out
}
