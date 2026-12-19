/**
 * Place an assignment in its course tree and select, by rule, what it needs
 * (portal/course/course-source.ts, docs/archive/roadmap-2026-12-13.md R2). Pure: no I/O, no clock, no model.
 *
 * Placement (first that succeeds): the node whose address is the assignment's (`address`), a node
 * with the same item title (`title`), the one item listed under the title of the page the
 * assignment opens (`page-title`), a module carrying the unit number the assignment's title names
 * (`number`), else `none`.
 *
 * Picks, in PICK_ROLE_ORDER: the assignment's own instructions (its node's description and content,
 * a file handed out under the same title), its module's description, an earlier instance of the same
 * series when its own text is thin, a rubric, every node the instructions name (by link, title, unit
 * number or author-year), the readable files of its module, the syllabus. Hidden and self-tracking
 * (checklist) nodes are never picked. Nothing here knows a portal: only the tree's shape and words.
 */
import { isSharedDocumentLink } from './connectors/shared-documents'
import {
  PICK_ROLE_ORDER,
  type AssignmentRef,
  type CourseLink,
  type CourseNode,
  type CoursePick,
  type CoursePickRole,
  type CoursePlacement,
  type CourseSelection,
  type CourseTree
} from './course-source'

export const MAX_OUTSIDE_LINKS = 8
/**
 * Outside links the selection may list. More than are read: when the course splits the class, the
 * reader first drops the links that belong to other students' parts (student-share.ts), and only
 * then counts to MAX_OUTSIDE_LINKS — so six group boards cannot crowd out the student's reading.
 */
export const MAX_OUTSIDE_LINK_CANDIDATES = 24
/** Own instructions (page + own description + unit description) under this much real text are "thin". */
export const THIN_INSTRUCTIONS_CHARS = 400
/** A description at least this long counts as holding a series' instructions. */
export const SUBSTANTIAL_DESCRIPTION_CHARS = 250
/**
 * A page that names more course items than this is not naming material, it is showing the course
 * menu (portal pages often carry the whole table of contents beside the assignment). What only the
 * page names is then ignored; what the course's own instruction texts name always counts.
 */
export const PAGE_NAMED_MAX = 6
/** A module holding more than this share of a course's documents is the course, not a unit. */
export const UNIT_SCOPE_MAX_SHARE = 0.5
/** How many documents the Course Model's coverage may add to a task's own picks. */
const COVERED_PICKS_MAX = 1

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Addresses
// ─────────────────────────────────────────────────────────────────────────────────────────────

function parseUrl(u: string | undefined): URL | null {
  if (!u) return null
  try {
    const x = new URL(u)
    return /^https?:$/.test(x.protocol) ? x : null
  } catch {
    return null
  }
}

function cleanPath(p: string): string {
  let s = p
  try {
    s = decodeURIComponent(p)
  } catch {
    /* keep raw */
  }
  return s.replace(/\/+$/, '').toLowerCase() || '/'
}

/**
 * The contract's "same item" rule: same origin and path, and every query parameter of the node's
 * address present with the same value in the other address (which may carry more parameters).
 */
export function isSameItemAddress(nodeUrl: string | undefined, otherUrl: string | undefined): boolean {
  const a = parseUrl(nodeUrl)
  const b = parseUrl(otherUrl)
  if (!a || !b) return false
  if (a.origin.toLowerCase() !== b.origin.toLowerCase()) return false
  if (cleanPath(a.pathname) !== cleanPath(b.pathname)) return false
  for (const [k, v] of a.searchParams) {
    if (!b.searchParams.getAll(k).includes(v)) return false
  }
  return true
}

function nodeAddresses(n: CourseNode): string[] {
  return [n.url, ...(n.altUrls || [])].filter((u): u is string => typeof u === 'string' && u.length > 0)
}

/** How specific a node address is (more identifying parameters = more specific). */
function addressSpecificity(u: string): number {
  const x = parseUrl(u)
  return x ? [...x.searchParams.keys()].length : 0
}

function nodeMatchesAddress(n: CourseNode, url: string): number {
  let best = -1
  for (const a of nodeAddresses(n)) if (isSameItemAddress(a, url)) best = Math.max(best, addressSpecificity(a))
  return best
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Words and titles
// ─────────────────────────────────────────────────────────────────────────────────────────────

const FILE_EXT_RE = /\.(pdf|docx?|pptx?|xlsx?|txt|md|rtf|csv|html?|odt|odp|key|pages|mp4|mp3|m4a|mov|png|jpe?g)$/i

/**
 * Same normalisation as reactive-grounding.ts `isSameItemTitle` (kept local: that module drives the
 * browser): a trailing "(…)" and a "- Discussion"/"- Assignment" style type suffix are ignored.
 */
function itemTitleKey(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(FILE_EXT_RE, '')
    .replace(/\s*[([][^)\]]*[)\]]\s*$/g, '')
    .replace(/\s+[-–—|:]\s+(?:discussion|assignment|quiz|dropbox|submission|topic|forum)s?$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function isSameItemTitle(a: string, b: string): boolean {
  const x = itemTitleKey(a)
  return x.length >= 8 && x === itemTitleKey(b)
}

/** Words that name where work goes or what a document is about it, not what the work is. */
const HOLDER_WORDS_RE =
  /\b(?:submission|submissions|submit|upload|uploads|dropbox|drop box|folder|hand in|handin|instructions?|guidelines?|directions|description|overview|details|prompt|assignment sheet|assignment|brief|handout)\b/g

/** An item's title with the "where it is handed in / what document it is" words removed. */
function coreTitle(s: string): string {
  return itemTitleKey(s).replace(HOLDER_WORDS_RE, ' ').replace(/\s+/g, ' ').trim()
}

/** Items of a course that ask for work (their own text says what to hand in; they teach nothing). */
export const ACTIVITY_NODE_KINDS: ReadonlySet<string> = new Set(['assignment', 'discussion', 'quiz', 'tool', 'checklist'])

/**
 * The activity a document is the handout of: an assignment, discussion or quiz of the course whose
 * own title (the "where it is handed in" words removed, eight characters or more) stands whole in
 * the document's name. "Final Project Instructions & Grading Rubric" is the Final Project's
 * handout: instructions for that work, not teaching material. Null when the name carries no
 * activity's title.
 */
export function activityHandoutOf(name: string, nodes: readonly CourseNode[]): CourseNode | null {
  const hay = ` ${itemTitleKey(name)} `
  let best: CourseNode | null = null
  let bestLen = 0
  for (const n of nodes) {
    if (!ACTIVITY_NODE_KINDS.has(n.kind)) continue
    const core = coreTitle(n.title)
    if (core.length < 8 || core.length <= bestLen) continue
    if (hay.includes(` ${core} `)) {
      best = n
      bestLen = core.length
    }
  }
  return best
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'your', 'you', 'our', 'this', 'that', 'these', 'those', 'are',
  'was', 'were', 'will', 'can', 'its', 'his', 'her', 'their', 'has', 'have', 'not', 'but', 'all', 'any', 'each',
  'about', 'over', 'under', 'what', 'how', 'why', 'who', 'when', 'which', 'also', 'more', 'most', 'one', 'two',
  'part', 'week', 'weeks', 'module', 'modules', 'unit', 'units', 'chapter', 'chapters', 'lesson', 'lessons',
  'session', 'sessions', 'topic', 'topics', 'page', 'pages', 'file', 'document', 'pdf', 'docx', 'pptx'
])

function words(s: string): string[] {
  return (s || '').toLowerCase().match(/[a-z][a-z'’-]*[a-z]|[a-z]/g) || []
}

function significantWords(s: string): string[] {
  return words(s).filter((w) => w.length >= 3 && !STOPWORDS.has(w))
}

/** Lower-case letters and digits, single spaces, padded with a space each side for phrase lookups. */
function phraseNorm(s: string): string {
  return ` ${(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, ' ').trim()} `
}

/** Real text length: whitespace collapsed. */
export function realTextLength(s: string): number {
  return (s || '').replace(/\s+/g, ' ').trim().length
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Unit numbers ("Week 6", "Module 8", "Ch. 7", "Weeks 3, 5 and 9", "Modules 2–4")
// ─────────────────────────────────────────────────────────────────────────────────────────────

const UNIT_LABEL_SRC = String.raw`weeks?|wk|modules?|mod\.?|units?|chapters?|ch\.?|lessons?|sessions?|topics?`
const UNIT_REF_RE = new RegExp(String.raw`\b(${UNIT_LABEL_SRC})\s*#?\s*(\d{1,3})\b`, 'gi')

function unitLabel(raw: string): string {
  const l = raw.toLowerCase().replace(/\.$/, '')
  if (l === 'wk' || l.startsWith('week')) return 'week'
  if (l === 'ch' || l.startsWith('chapter')) return 'chapter'
  if (l === 'mod') return 'module'
  return l.replace(/s$/, '')
}

export interface UnitRef {
  label: string
  n: number
}

/** Every "<unit label> <number>" in the text, in order. */
export function unitRefsIn(text: string): UnitRef[] {
  const out: UnitRef[] = []
  const re = new RegExp(UNIT_REF_RE.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(text || '')) !== null) {
    const n = Number(m[2])
    if (n > 0 && n < 1000) out.push({ label: unitLabel(m[1]), n })
  }
  return out
}

const LIST_SEP_SRC = String.raw`\s*(?:,\s*(?:and|&|or)?|and|&|or|to|through|thru|-|–|—)\s*`
const UNIT_LIST_RE = new RegExp(
  String.raw`\b(${UNIT_LABEL_SRC})\s*#?\s*(\d{1,3}(?:${LIST_SEP_SRC}(?:(?:${UNIT_LABEL_SRC})\s*#?\s*)?\d{1,3}\b)*)`,
  'gi'
)

/**
 * Units the text names, with lists and ranges expanded: "Weeks 3, 5 and 9" → week 3, 5, 9;
 * "Modules 2–4" → module 2, 3, 4; "Week 3 and Week 5" → week 3, 5. Ranges over 20 are ignored.
 */
export function namedUnitsIn(text: string): UnitRef[] {
  const out: UnitRef[] = []
  const seen = new Set<string>()
  const add = (label: string, n: number): void => {
    const k = `${label} ${n}`
    if (n > 0 && n < 1000 && !seen.has(k)) {
      seen.add(k)
      out.push({ label, n })
    }
  }
  const re = new RegExp(UNIT_LIST_RE.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(text || '')) !== null) {
    let label = unitLabel(m[1])
    const tokenRe = new RegExp(String.raw`(\d{1,3})|(\bto\b|\bthrough\b|\bthru\b|[-–—])|\b(${UNIT_LABEL_SRC})`, 'gi')
    const tokens: Array<{ n?: number; range?: boolean; label?: string }> = []
    let t: RegExpExecArray | null
    while ((t = tokenRe.exec(m[2])) !== null) {
      tokens.push(t[1] ? { n: Number(t[1]) } : t[2] ? { range: true } : { label: unitLabel(t[3]) })
    }
    let prev: number | null = null
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.label) {
        // "Modules 2–4 and Chapter 7": a new label starts a new run
        if (tok.label !== label) prev = null
        label = tok.label
      } else if (tok.n !== undefined) {
        add(label, tok.n)
        prev = tok.n
      } else if (tok.range && prev !== null) {
        // "Week 3 to Week 5": the end may repeat the same label
        const j = tokens[i + 1]?.label === label ? i + 2 : i + 1
        const end = tokens[j]?.n
        if (end !== undefined && end > prev && end - prev <= 20) for (let k = prev + 1; k < end; k++) add(label, k)
      }
    }
  }
  return out
}

/** The unit numbers a module title carries: by label, or a title that begins with the number. */
function moduleUnits(title: string): { refs: UnitRef[]; leading: number | null } {
  const lead = /^\s*0*(\d{1,3})(?:\b|[.:)\-–—])/.exec(title || '')
  return { refs: unitRefsIn(title), leading: lead ? Number(lead[1]) : null }
}

/**
 * Labels that count the same things. A course's containers are called module, unit, lesson, session
 * or topic interchangeably; weeks count the calendar and chapters count a textbook, and neither
 * lines up with container numbers ("Module 8 (Week 10)", "Unit 3: Chapters 5–6").
 */
const CONTAINER_LABELS = new Set(['module', 'unit', 'lesson', 'session', 'topic'])
function sameCounting(a: string, b: string): boolean {
  return a === b || (CONTAINER_LABELS.has(a) && CONTAINER_LABELS.has(b))
}

/**
 * Visible modules carrying unit number `ref.n`: the same label first; else a label that counts the
 * same things, or a title that begins with the bare number and carries no unit label of its own.
 */
function modulesForUnit(tree: TreeIndex, ref: UnitRef): CourseNode[] {
  const mods = tree.nodes.filter((n) => n.kind === 'module' && !tree.isHidden(n))
  const sameLabel = mods.filter((n) => moduleUnits(n.title).refs.some((r) => r.n === ref.n && r.label === ref.label))
  if (sameLabel.length > 0) return sameLabel
  return mods.filter((n) => {
    const u = moduleUnits(n.title)
    return u.refs.some((r) => r.n === ref.n && sameCounting(r.label, ref.label)) || (u.refs.length === 0 && u.leading === ref.n)
  })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tree index
// ─────────────────────────────────────────────────────────────────────────────────────────────

class TreeIndex {
  readonly nodes: CourseNode[]
  readonly courseName: string
  readonly byId = new Map<string, CourseNode>()
  readonly position = new Map<string, number>()
  private readonly children = new Map<string, CourseNode[]>()
  private readonly hiddenCache = new Map<string, boolean>()

  constructor(tree: CourseTree) {
    this.nodes = Array.isArray(tree.nodes) ? tree.nodes : []
    this.courseName = typeof tree.courseName === 'string' ? tree.courseName : ''
    this.nodes.forEach((n, i) => {
      if (!this.byId.has(n.id)) {
        this.byId.set(n.id, n)
        this.position.set(n.id, i)
      }
    })
    for (const n of this.nodes) {
      if (n.parentId) {
        const list = this.children.get(n.parentId) || []
        list.push(n)
        this.children.set(n.parentId, list)
      }
    }
  }

  parent(n: CourseNode): CourseNode | null {
    return n.parentId ? this.byId.get(n.parentId) || null : null
  }

  /** Ancestors, nearest first (guarded against cycles). */
  ancestors(n: CourseNode): CourseNode[] {
    const out: CourseNode[] = []
    const seen = new Set<string>([n.id])
    let p = this.parent(n)
    while (p && !seen.has(p.id)) {
      out.push(p)
      seen.add(p.id)
      p = this.parent(p)
    }
    return out
  }

  depth(n: CourseNode): number {
    return this.ancestors(n).length
  }

  /** Hidden itself or inside a hidden container. */
  isHidden(n: CourseNode): boolean {
    const c = this.hiddenCache.get(n.id)
    if (c !== undefined) return c
    const h = Boolean(n.hidden) || this.ancestors(n).some((a) => Boolean(a.hidden))
    this.hiddenCache.set(n.id, h)
    return h
  }

  /** All descendants in tree order. */
  descendants(n: CourseNode): CourseNode[] {
    const ids = new Set<string>([n.id])
    const out: CourseNode[] = []
    // Tree order puts parents before children, so one pass collects the subtree
    for (const x of this.nodes) {
      if (x.parentId && ids.has(x.parentId) && !ids.has(x.id)) {
        ids.add(x.id)
        out.push(x)
      }
    }
    return out
  }

  /** Nearest module: the node itself when it is one, else its nearest ancestor of kind module. */
  moduleOf(n: CourseNode): CourseNode | null {
    if (n.kind === 'module') return n
    return this.ancestors(n).find((a) => a.kind === 'module') || null
  }

  isWithin(n: CourseNode, container: CourseNode): boolean {
    return n.id === container.id || this.ancestors(n).some((a) => a.id === container.id)
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Placement
// ─────────────────────────────────────────────────────────────────────────────────────────────

const ITEM_KINDS = new Set(['assignment', 'discussion', 'quiz', 'tool', 'file'])

function kindRank(n: CourseNode): number {
  if (ITEM_KINDS.has(n.kind)) return 0
  if (n.kind === 'module') return 2
  return 1
}

/** The parts a page title is made of ("Week 16 To-Do List - ECON 320: Tourism Economics"). */
const PAGE_TITLE_SEPARATOR_RE = /\s+[-–—]\s+|:\s+|\s*[|·]\s*/

/**
 * The items listed under the page's own title: an item (never a container, a link or a
 * self-tracking list a connector knows as one) whose title, eight characters or more of it, is
 * the page title's first part or parts, or one of its parts. A part that is the course's own name
 * (a page title very often ends with it) is no item's title here: an item called after the course
 * is not where the page sits. The longest such title wins; every item carrying it is returned
 * (the caller places only when there is one).
 */
function pageTitleNodes(t: TreeIndex, pageTitle: string, courseName: string): CourseNode[] {
  const courseKey = itemTitleKey(courseName)
  const raw = pageTitle.split(PAGE_TITLE_SEPARATOR_RE).map((x) => x.trim()).filter(Boolean)
  if (raw.length === 0) return []
  const parts = raw.map((x) => itemTitleKey(x))
  // An item's own title may hold a separator ("Week 16: Lecture Video"): the first parts together
  const leading = new Set<string>()
  for (let i = 1; i <= raw.length; i++) leading.add(itemTitleKey(raw.slice(0, i).join(' - ')))
  let best: CourseNode[] = []
  let bestLen = 0
  for (const n of t.nodes) {
    if (n.kind === 'module' || n.kind === 'link' || n.kind === 'checklist' || t.isHidden(n)) continue
    const key = itemTitleKey(n.title)
    if (key.length < 8 || key.length < bestLen) continue
    if (courseKey && (courseKey.includes(key) || key.includes(courseKey))) continue
    if (!(leading.has(key) || parts.includes(key))) continue
    if (key.length > bestLen) {
      best = []
      bestLen = key.length
    }
    best.push(n)
  }
  return best
}

function placeAssignment(t: TreeIndex, a: AssignmentRef): CoursePlacement {
  // 1. address
  let best: { node: CourseNode; spec: number } | null = null
  for (const n of t.nodes) {
    if (n.kind === 'checklist') continue
    const spec = Math.max(...[a.url, ...(a.altUrls || [])].filter(Boolean).map((u) => nodeMatchesAddress(n, u)), -1)
    if (spec < 0) continue
    const better =
      !best ||
      spec > best.spec ||
      (spec === best.spec && Number(t.isHidden(best.node)) > Number(t.isHidden(n))) ||
      (spec === best.spec && t.isHidden(best.node) === t.isHidden(n) && kindRank(n) < kindRank(best.node))
    if (better) best = { node: n, spec }
  }
  if (best) return { nodeId: best.node.id, moduleId: t.moduleOf(best.node)?.id ?? null, how: 'address' }

  // 2. title
  const sameTitle = t.nodes.filter(
    (n) => !t.isHidden(n) && n.kind !== 'checklist' && n.kind !== 'link' && isSameItemTitle(n.title, a.title)
  )
  if (sameTitle.length > 0) {
    const node = [...sameTitle].sort((x, y) => kindRank(x) - kindRank(y) || (t.position.get(x.id)! - t.position.get(y.id)!))[0]
    return { nodeId: node.id, moduleId: t.moduleOf(node)?.id ?? null, how: 'title' }
  }

  // 3. the page's own title: the checklist knows the task under another title and address than
  //    the course lists its page under (an entry of a to-do list, a hand-in form). A page titles
  //    itself "<its item> - <its course>": the one item whose whole title opens the page's title,
  //    or stands as one of its parts, is that page. Two items under one title decide nothing.
  const onPage = pageTitleNodes(t, a.pageTitle || '', t.courseName)
  if (onPage.length === 1) return { nodeId: onPage[0].id, moduleId: t.moduleOf(onPage[0])?.id ?? null, how: 'page-title' }

  // 4. number: the title first, then the first lines of the page
  const firstLines = (a.pageText || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5).join('\n')
  for (const text of [a.title, firstLines]) {
    for (const ref of unitRefsIn(text)) {
      const mods = modulesForUnit(t, ref)
      // A week and its own sub-module ("Week 6" > "Week 6 Readings") both carry the number: the outer one
      const outer = mods.filter((m) => !t.ancestors(m).some((x) => mods.includes(x)))
      if (outer.length === 1) return { nodeId: null, moduleId: outer[0].id, how: 'number' }
    }
  }
  return { nodeId: null, moduleId: null, how: 'none' }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Picks
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const RUBRIC_TITLE_RE = /\b(?:rubrics?|grading\s+(?:criteria|guide|scheme)|scoring\s+(?:guide|rubric)|marking\s+(?:criteria|guide|scheme|rubric))\b/i
const RUBRIC_WORDS = new Set(['rubric', 'rubrics', 'grading', 'criteria', 'scoring', 'guide', 'marking', 'scheme'])
/** A title that names a course's syllabus (also read by the Study side for the grading scheme). */
export const SYLLABUS_TITLE_RE = /\b(?:syllabus|syllabi|course\s+outline|course\s+information|course\s+info)\b/i
const BACK_REFERENCE_RE =
  /\b(?:same|identical)\s+(?:instructions|guidelines|directions|format|requirements|prompt)\b|\b(?:see|follow|use)\s+(?:the\s+)?(?:instructions|guidelines|directions)\s+(?:from|in|given\s+in|posted\s+in|of)\s+(?:the\s+)?(?:first|earlier|previous|prior|week\s*1|module\s*1|unit\s*1)\b|\bas\s+(?:in|for|with|described\s+in)\s+(?:the\s+)?(?:first|earlier|previous|prior)\s+(?:week|module|unit|reflection|assignment|one)s?\b|\b(?:previous|earlier|prior)\s+(?:weeks?|modules?|units?)'?s?\s+(?:instructions|guidelines|directions)\b/i

/** A title as written, with its leading unit prefix ("Week 3: ", "Module 2 - ") and extension removed. */
function nameForLookup(s: string): string {
  return (s || '')
    .replace(FILE_EXT_RE, '')
    .replace(new RegExp(String.raw`^\s*(?:(?:${UNIT_LABEL_SRC})\s*#?\s*\d{1,3}|\d{1,3})\s*[:.)\-–—|]?\s*`, 'i'), '')
    .replace(/[_]+/g, ' ')
    .trim()
}

/**
 * The parts of a reading-list title that can stand alone as the work's name. Instructors list a
 * reading as "Title - Author (25 pp)", "“Title” by Author", "Author: Title" or "Title | Source",
 * and then call it by its title alone in an assignment. Returned: every part between such
 * separators and every quoted part, without a trailing bracketed note. The whole title is not one
 * of them.
 */
export function titleCores(title: string): string[] {
  const name = nameForLookup(title)
  const out = new Set<string>()
  for (const m of name.matchAll(/["“”«»]([^"“”«»]{4,})["“”«»]/g)) out.add(m[1].trim())
  const bare = name.replace(/\s*[([][^()[\]]{0,40}[)\]]\s*$/g, '').trim()
  const parts = bare.split(/\s+[-–—|]\s+|\s+by\s+|:\s+/i).map((x) => x.replace(/^["“”«»'‘’\s]+|["“”«»'‘’\s.,;]+$/g, '').trim())
  if (parts.length > 1) for (const x of parts) if (x) out.add(x)
  if (bare !== name && bare) out.add(bare.replace(/^["“”«»\s]+|["“”«»\s]+$/g, ''))
  out.delete(name)
  return [...out]
}

/**
 * Items of different titles that share one name once their unit prefix is taken off ("Week 3
 * To-Do List", "Week 4 To-Do List", …): more than this many are a series, and the bare name
 * points at none of them.
 */
const SERIES_NAME_MAX = 2

/** A part of a title names the work only when it is this specific: three significant words. */
const TITLE_CORE_MIN_WORDS = 3

/**
 * True when the title (prefix-free) of 2+ significant words appears as a phrase in `instrNorm`,
 * or one of its cores (`titleCores`) of 3+ significant words does.
 */
function titleNamedIn(title: string, instrNorm: string): boolean {
  const name = nameForLookup(title)
  const named = (x: string, minWords: number): boolean => {
    if (significantWords(x).length < minWords) return false
    const p = phraseNorm(x)
    return p.trim().length >= 6 && instrNorm.includes(p)
  }
  return named(name, 2) || titleCores(title).some((core) => named(core, TITLE_CORE_MIN_WORDS))
}

/**
 * Two words of a listed title, side by side, both significant ("sacred groves", "subak system"):
 * how a work is called in passing ("the three pieces on religion (…, sacred groves, the Balinese
 * subak system)"). Taken inside one part of the title, never across its dashes or colons; a part
 * that reads like a name ("Sacred Groves") is words here, whatever its capitals.
 */
export function titleWordPairs(title: string): string[] {
  const name = nameForLookup(title)
  const parts = titleCores(title)
  const out = new Set<string>()
  for (const part of parts.length > 0 ? parts : [name]) {
    const toks = phraseNorm(part).trim().split(' ').filter(Boolean)
    for (let i = 0; i + 1 < toks.length; i++) {
      const [x, y] = [toks[i], toks[i + 1]]
      if (x.length >= 3 && y.length >= 3 && !STOPWORDS.has(x) && !STOPWORDS.has(y) && !/^\d+$/.test(x) && !/^\d+$/.test(y)) out.add(`${x} ${y}`)
    }
  }
  return [...out]
}

/** One list may name this many works at most; a longer bracket is prose, not a list of works. */
const WRITTEN_LIST_MAX_ITEMS = 8

/**
 * Lists written in brackets: "(climate change and religion, sacred groves, the Balinese subak
 * system)" → three items. Two items at least, each a short phrase (six words at most), split at
 * commas and semicolons only: an "and" inside an item belongs to it.
 */
export function bracketListsIn(text: string): string[][] {
  const out: string[][] = []
  for (const m of (text || '').replace(/\s+/g, ' ').matchAll(/\(([^()]{5,400})\)/g)) {
    const items = m[1]
      .split(/\s*[,;]\s*/)
      .map((x) => x.replace(/^(?:and|or)\s+/i, '').trim())
      .filter(Boolean)
    if (items.length < 2 || items.length > WRITTEN_LIST_MAX_ITEMS) continue
    if (items.some((x) => x.split(' ').length > 6)) continue
    out.push(items)
  }
  return out
}

const NOT_SURNAMES = new Set([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november',
  'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'spring', 'summer', 'fall', 'autumn', 'winter', 'term', 'semester', 'quarter', 'year', 'since', 'until',
  'by', 'in', 'on', 'the', 'and', 'due', 'week', 'module', 'unit', 'chapter', 'lesson', 'session', 'topic',
  'class', 'course', 'copyright', 'edition', 'version', 'page', 'pages', 'from', 'before', 'after', 'during',
  'of', 'for', 'to', 'at', 'as', 'or', 'et', 'al'
])

export interface AuthorYearRef {
  surnames: string[]
  year: number
}

/** "Okafor (2019)", "Okafor and Lindqvist 2021", "(Okafor, 2019)", "Okafor et al. (2019)". */
export function authorYearRefsIn(text: string): AuthorYearRef[] {
  const out: AuthorYearRef[] = []
  const name = String.raw`[A-Z][A-Za-zÀ-ɏ'’-]+`
  const re = new RegExp(
    String.raw`\b(${name})((?:\s*,\s*${name})*(?:\s*,?\s*(?:and|&)\s+${name})?)(?:\s+et\s+al\.?)?\s*,?\s*\(?\s*((?:19|20)\d{2})[a-z]?\b`,
    'g'
  )
  let m: RegExpExecArray | null
  while ((m = re.exec(text || '')) !== null) {
    const names = [m[1], ...(m[2] ? m[2].split(/\s*(?:,|\band\b|&)\s*/) : [])]
      .map((s) => s.trim())
      // Two letters at least ("Wu"); never an all-capitals abbreviation ("UN 2015", "US 2020")
      .filter((s) => s.length >= 2 && s !== s.toUpperCase() && !NOT_SURNAMES.has(s.toLowerCase()))
    if (names.length === 0) continue
    out.push({ surnames: names, year: Number(m[3]) })
  }
  return out
}

function matchesAuthorYear(n: CourseNode, refs: AuthorYearRef[]): AuthorYearRef | null {
  const hay = `${n.title} ${n.fileName || ''}`
  const years = (hay.match(/\b(?:19|20)\d{2}\b/g) || []).map(Number)
  for (const r of refs) {
    const hasName = r.surnames.some((s) => new RegExp(String.raw`(?:^|[^A-Za-z])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^A-Za-z])`, 'i').test(hay))
    if (!hasName) continue
    if (years.length > 0 && !years.includes(r.year)) continue
    return r
  }
  return null
}

function seriesKey(title: string): string | null {
  const k = itemTitleKey(title)
  if (!/\d/.test(k)) return null
  const key = k.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()
  // The key must say what the item is beyond its unit number ("Module #" alone is a unit, not a series)
  if (significantWords(key.replace(/#/g, ' ')).length === 0) return null
  return key
}

/** A regex for the series phrase inside a description: "Module 8 Video Reflection" → /module\s*\d+\s*video\s*reflection/. */
function seriesPhraseRes(title: string): RegExp[] {
  const k = itemTitleKey(title)
  if (!/\d/.test(k)) return []
  const esc = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const toks = k.split(' ').filter(Boolean)
  const full = toks.map((w) => (/^\d+$/.test(w) ? String.raw`\d+` : esc(w))).join(String.raw`[^a-z0-9]*`)
  const out = [new RegExp(String.raw`\b${full}\b`, 'i')]
  // The phrase without its unit label and number ("Video Reflection"), when it still says something
  const core = k.replace(new RegExp(String.raw`\b(?:${UNIT_LABEL_SRC})\s*\d+\b`, 'gi'), ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim()
  if (core && core !== k && significantWords(core).length >= 2) {
    out.push(new RegExp(String.raw`\b${core.split(' ').map(esc).join(String.raw`[^a-z0-9]*`)}\b`, 'i'))
  }
  return out
}

// ── Outside links ──────────────────────────────────────────────────────────────────────────────

const SOCIAL_OR_STORE_HOST_RE =
  /(?:^|\.)(?:facebook\.com|fb\.com|twitter\.com|x\.com|instagram\.com|linkedin\.com|tiktok\.com|pinterest\.com|threads\.net|snapchat\.com|reddit\.com|apps\.apple\.com|itunes\.apple\.com|play\.google\.com)$/i
const SERVICE_HOST_RE = /^(?:help|support|status|accounts?|login|signin|sso|auth|idp|privacy|accessibility)\./i
const SERVICE_PATH_RE =
  /\/(?:help|support|faq|privacy|privacy-policy|accessibility|terms|terms-of-use|legal|cookies?|login|log-in|signin|sign-in|signup|sign-up|logout|sso|oauth2?|auth|saml|cas\/login)(?:\/|$|\.)/i
const SEARCH_PATH_RE = /\/(?:search|results)\/?$/i
const SEARCH_PARAMS = ['q', 'query', 'search_query', 'p', 'text', 'keyword', 'keywords']
const SERVICE_TEXT_RE = /^\s*(?:help|support|privacy(?: policy)?|accessibility|terms(?: of (?:use|service))?|log ?in|sign ?in|sign ?up|log ?out|sign ?out|cookie[s ]?(?:policy|settings)?)\s*$/i

/** An outside address worth reading for this course: http(s), off the course's site, not a service page. */
/**
 * A portal often shows an outside page through a page of its own that carries the real address in
 * a parameter (an "external link" wrapper around an embedded board or document). When `href` is on
 * the course's own site and one of its parameters is a whole address on another site, that address
 * is the link. Anything else comes back unchanged.
 */
export function carriedOutsideAddress(href: string, courseUrl: string): string {
  try {
    const u = new URL(href)
    const home = new URL(courseUrl).hostname
    if (u.hostname !== home) return href
    for (const v of u.searchParams.values()) {
      if (!/^https?:\/\//i.test(v)) continue
      const inner = new URL(v)
      if (inner.hostname && inner.hostname !== home) return inner.href
    }
  } catch {
    /* not an address: unchanged */
  }
  return href
}

export function isOutsideMaterialLink(link: CourseLink, courseUrl: string): boolean {
  const u = parseUrl(link.href)
  if (!u) return false
  if (SOCIAL_OR_STORE_HOST_RE.test(u.hostname)) return false
  if (SERVICE_HOST_RE.test(u.hostname) || SERVICE_PATH_RE.test(u.pathname) || SERVICE_TEXT_RE.test(link.text || '')) return false
  // A page of search results is a list of other pages, not material (an instructor's "search for …" link)
  if (SEARCH_PATH_RE.test(u.pathname) && SEARCH_PARAMS.some((k) => (u.searchParams.get(k) || '').trim())) return false
  const course = parseUrl(courseUrl)
  const sharedDoc = isSharedDocumentLink(link.href)
  if (course && course.hostname.toLowerCase() === u.hostname.toLowerCase() && !sharedDoc) return false
  return true
}

// ── Selection ──────────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A work named by a name alone ("the articles by Kimmerer, Raffles and Beldo")
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A name points at a work only when it stands on that one work in the course's listed titles. An
 * author of two readings, named in passing, would bring both in (measured: 68,000 characters of
 * unasked reading in one package).
 */
export const NAME_WORKS_MAX = 1

const NAME_PIECE_RE = /^\p{Lu}[\p{L}'’-]{2,}(?:\s\p{Lu}[\p{L}'’-]{2,})?$/u

/**
 * The parts of a listed title that are names: one to three pieces joined by "&", "and" or commas,
 * each one or two capitalised words ("Kimmerer", "Barker & Feiner", "Beneria et al", "United
 * Nations"). A reading is listed as "Title - Author" or "Author - Title"; which side is the author
 * is not known and does not need to be: a short title in capitals ("Feminism") written the same way
 * in the instructions names the work just as well.
 */
export function titleNameParts(title: string): string[][] {
  const out: string[][] = []
  for (const core of titleCores(title)) {
    const bare = core
      .replace(/\s*[([][^()[\]]{0,40}[)\]]\s*$/g, '')
      .replace(/,?\s+et\.?\s+al\.?$/i, '')
      .trim()
    const pieces = bare
      .split(/\s*(?:&|,|\band\b)\s*/i)
      .map((x) => x.trim())
      .filter(Boolean)
    if (pieces.length === 0 || pieces.length > 3) continue
    if (!pieces.every((x) => NAME_PIECE_RE.test(x) && !NOT_SURNAMES.has(x.toLowerCase()))) continue
    // One short word is too little to be a name
    if (pieces.length === 1 && pieces[0].length < 4) continue
    out.push(pieces)
  }
  return out
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * True when `name` is written in `raw` as a name: with the same capitals, as whole words, inside a
 * sentence (a sentence's first word has a capital whatever it is), and never in lower case anywhere
 * in the same text (then it is an ordinary word there). A line break is a space: a document's
 * lines wrap in the middle of sentences.
 */
export function nameWrittenIn(name: string, raw: string): boolean {
  if (!name || !raw) return false
  const whole = (x: string, flags: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(x)}(?![\\p{L}\\p{N}])`, flags)
  if (name !== name.toLowerCase() && whole(name.toLowerCase(), 'u').test(raw)) return false
  for (const m of raw.matchAll(whole(name, 'gu'))) {
    const before = raw.slice(Math.max(0, (m.index ?? 0) - 4), m.index ?? 0)
    if (/[\p{L}\p{N},;&]\s{1,3}$|\($/u.test(before)) return true
  }
  return false
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The course so far
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A course counts its units when at least this many of its top-level modules carry a number of
 * their own in one counting ("Week 1", "Week 2"). Two is a count already: early in a term, or in a
 * short course, two weeks are all there are (local Moodle 2026-12-12: a final paper asking for
 * "both course readings" in a course of two weeks got one of them).
 */
const COUNTED_COURSE_MIN_UNITS = 2

/** The first unit number a title carries in the course's own counting (week, or module/unit/…). */
function unitNumberIn(title: string, counting: string): number | null {
  const ref = unitRefsIn(title).find((r) => sameCounting(r.label, counting))
  return ref ? ref.n : null
}

/**
 * The documents of the course's counted units up to the assignment's place, nearest unit first.
 *  - The counting is the label most top-level modules are numbered with ("Week 3", "Module 3").
 *  - A document's unit is the number in its own title ("Module 2 Lecture Slides"), else that of
 *    the nearest module around it.
 *  - The assignment's place: the number of the unit it sits in; else, for an item between the
 *    units, the number of the nearest counted module on the earlier side — the side the numbers
 *    fall towards, since courses are listed oldest first or newest first; else unknown (`upTo`
 *    null: an item outside the sequence draws on every counted unit).
 * A document listed twice (in its week and in a "Readings" folder) is offered once.
 */
function courseSoFarFor(
  t: TreeIndex,
  placed: CourseNode | null,
  unitChain: CourseNode[],
  free: (n: CourseNode) => boolean
): { nodeIds: string[]; upTo: number | null } {
  const top = t.nodes.filter((n) => n.kind === 'module' && !n.parentId)
  // Numbers, not modules: two modules both called "Week 1" are one unit
  const labels = new Map<string, Set<number>>()
  for (const m of top) {
    const ref = unitRefsIn(m.title)[0]
    if (ref) labels.set(ref.label, (labels.get(ref.label) ?? new Set<number>()).add(ref.n))
  }
  const counting = [...labels.entries()].sort((x, y) => y[1].size - x[1].size)[0]
  if (!counting || counting[1].size < COUNTED_COURSE_MIN_UNITS) return { nodeIds: [], upTo: null }
  const label = counting[0]
  const numbered = top.map((m) => ({ m, n: unitNumberIn(m.title, label) })).filter((x): x is { m: CourseNode; n: number } => x.n !== null)

  // The assignment's place
  let upTo: number | null = null
  for (const m of unitChain) {
    const n = unitNumberIn(m.title, label)
    if (n !== null) {
      upTo = n
      break
    }
  }
  if (upTo === null && placed) {
    let rises = 0
    for (let i = 1; i < numbered.length; i++) rises += Math.sign(numbered[i].n - numbered[i - 1].n)
    const at = t.position.get(placed.id)!
    const earlier = numbered.filter((x) => (rises >= 0 ? t.position.get(x.m.id)! < at : t.position.get(x.m.id)! > at))
    if (earlier.length > 0) upTo = rises >= 0 ? earlier[earlier.length - 1].n : earlier[0].n
  }

  const unitOf = (n: CourseNode): number | null => {
    const own = unitNumberIn(n.title, label)
    if (own !== null) return own
    // A number that continues the count of the documents listed beside it ("Modlue 3 Lecture
    // Slides" between "Module 2 …" and "Module 4 …": a slip in the label, not in the number)
    const beside = t.nodes.filter((x) => x.parentId === n.parentId && x.kind === n.kind)
    const at = beside.indexOf(n)
    const neighbours = [beside[at - 1], beside[at + 1]].map((x) => (x ? unitNumberIn(x.title, label) : null)).filter((k): k is number => k !== null)
    if (neighbours.length > 0) {
      const inTitle = (n.title.match(/(?<![\p{L}\p{N}])\d{1,3}(?![\p{L}\p{N}])/gu) || []).map(Number)
      const next = inTitle.find((k) => neighbours.every((j) => Math.abs(j - k) === 1))
      if (next !== undefined) return next
    }
    for (const m of t.ancestors(n)) {
      const k = m.kind === 'module' ? unitNumberIn(m.title, label) : null
      if (k !== null) return k
    }
    return null
  }
  const seen = new Set<string>()
  const docs: Array<{ id: string; unit: number; pos: number }> = []
  for (const n of t.nodes) {
    if (n.kind !== 'file' || !n.readable || !free(n)) continue
    if (RUBRIC_TITLE_RE.test(n.title) || SYLLABUS_TITLE_RE.test(n.title) || SYLLABUS_TITLE_RE.test(n.fileName || '')) continue
    const unit = unitOf(n)
    if (unit === null || (upTo !== null && unit > upTo)) continue
    const key = (n.fileName || n.title).trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    docs.push({ id: n.id, unit, pos: t.position.get(n.id)! })
  }
  // Nearest unit first (the latest, when the place is unknown), then the order the course lists them
  const from = upTo ?? Math.max(0, ...docs.map((d) => d.unit))
  docs.sort((x, y) => Math.abs(from - x.unit) - Math.abs(from - y.unit) || x.pos - y.pos)
  return { nodeIds: docs.map((d) => d.id), upTo }
}

/**
 * How much each course-so-far document shares the assignment's topic: instructions that point at
 * material by topic and not by name ("the ethics-focused readings of this course") are met by the
 * documents whose own title, or whose unit's title, carries the instructions' words. Each shared
 * word counts by how few of the course's documents carry it (ln(N / carriers)): a word every title
 * has counts nothing, a word of one unit counts most. Statistics over the course's own titles — no
 * word list, no phrase pattern. Only scores above zero are returned.
 */
function topicShareOf(t: TreeIndex, nodeIds: string[], instructions: string): Record<string, number> {
  const stem = (w: string): string => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)
  const asked = new Set(significantWords(instructions).map(stem))
  if (asked.size === 0 || nodeIds.length < 2) return {}
  const bags = new Map<string, Set<string>>()
  for (const id of nodeIds) {
    const n = t.byId.get(id)
    if (!n) continue
    const unitTitles = t.ancestors(n).filter((x) => x.kind === 'module').map((x) => x.title)
    bags.set(id, new Set(significantWords([n.title, ...unitTitles].join(' ')).map(stem)))
  }
  const carriers = new Map<string, number>()
  for (const bag of bags.values()) for (const w of bag) if (asked.has(w)) carriers.set(w, (carriers.get(w) || 0) + 1)
  const out: Record<string, number> = {}
  for (const [id, bag] of bags) {
    let score = 0
    for (const w of bag) if (asked.has(w)) score += Math.log(bags.size / carriers.get(w)!)
    if (score > 0) out[id] = Math.round(score * 1000) / 1000
  }
  return out
}

export function selectForAssignment(tree: CourseTree, a: AssignmentRef): CourseSelection {
  const t = new TreeIndex(tree)
  const placement = placeAssignment(t, a)
  const placed = placement.nodeId ? t.byId.get(placement.nodeId) || null : null
  const unit = placement.moduleId ? t.byId.get(placement.moduleId) || null : null
  const unitChain: CourseNode[] = unit ? [unit, ...t.ancestors(unit).filter((x) => x.kind === 'module')] : []

  const byRole = new Map<CoursePickRole, CoursePick[]>(PICK_ROLE_ORDER.map((r) => [r, []]))
  const taken = new Set<string>()
  const pickable = (n: CourseNode): boolean => !t.isHidden(n) && n.kind !== 'checklist'
  const add = (n: CourseNode | null | undefined, role: CoursePickRole, part: 'description' | 'content', reason: string): boolean => {
    if (!n || !pickable(n)) return false
    if (part === 'description' && !(n.description || '').trim()) return false
    if (part === 'content' && (!n.readable || n.kind === 'link' || n.kind === 'module')) return false
    const key = `${n.id}\u0000${part}`
    if (taken.has(key)) return false
    taken.add(key)
    byRole.get(role)!.push({ nodeId: n.id, role, part, reason })
    return true
  }

  // ── instructions
  if (placed) {
    const how =
      placement.how === 'address'
        ? 'its address is the assignment’s'
        : placement.how === 'page-title'
          ? 'the page the assignment opens carries its title'
          : 'it has the same title as the assignment'
    add(placed, 'instructions', 'description', `The assignment’s own instructions in the course (${how}).`)
    add(placed, 'instructions', 'content', `The assignment’s own page or document in the course (${how}).`)
  }
  const aCore = coreTitle(a.title)
  for (const n of t.nodes) {
    if (n.kind === 'module' || n.kind === 'link' || n === placed) continue
    const sameTitle = isSameItemTitle(n.title, a.title) || (n.fileName ? isSameItemTitle(n.fileName, a.title) : false)
    const sameCore = aCore.length >= 8 && (coreTitle(n.title) === aCore || (n.fileName ? coreTitle(n.fileName) === aCore : false))
    if (n.kind === 'file' && (sameTitle || sameCore)) {
      add(n, 'instructions', 'content', 'A document in the course with the same title as the assignment (the assignment handed out as a file).')
    } else if (sameCore || sameTitle) {
      add(n, 'instructions', 'description', 'Where the same assignment is handed in; its description holds instructions.')
      add(n, 'instructions', 'content', 'Where the same assignment is handed in; its page holds instructions.')
    }
  }

  // ── unit-instructions
  unitChain.forEach((m, i) => {
    add(
      m,
      'unit-instructions',
      'description',
      i === 0 ? 'The description of the module the assignment sits in.' : 'The description of the larger unit that module belongs to.'
    )
  })

  // ── series-instructions
  const ownText = [a.pageText, placed?.description || '', ...unitChain.map((m) => m.description || '')].join('\n')
  const thin = realTextLength(ownText) < THIN_INSTRUCTIONS_CHARS
  const refersBack = BACK_REFERENCE_RE.test(ownText)
  if (thin || refersBack) {
    const why = thin ? 'this one’s own instructions are thin' : 'its instructions refer back to earlier ones'
    const key = seriesKey(a.title) ?? (placed ? seriesKey(placed.title) : null)
    let found = false
    if (key) {
      for (const n of t.nodes) {
        if (found) break
        if (n === placed || n.kind === 'module' || n.kind === 'link' || !pickable(n)) continue
        if (seriesKey(n.title) !== key) continue
        const mod = t.moduleOf(n)
        const ownOk = realTextLength(n.description || '') >= SUBSTANTIAL_DESCRIPTION_CHARS
        const modOk = Boolean(mod && mod !== unit && pickable(mod) && realTextLength(mod.description || '') >= SUBSTANTIAL_DESCRIPTION_CHARS)
        if (!ownOk && !modOk) continue
        if (ownOk) add(n, 'series-instructions', 'description', `The earliest item of the same series with written instructions (“${n.title}”); ${why}.`)
        if (modOk) add(mod, 'series-instructions', 'description', `The module of the earliest item of the same series (“${n.title}”) explains it; ${why}.`)
        found = true
      }
    }
    if (!found) {
      const res = [...seriesPhraseRes(a.title), ...(placed ? seriesPhraseRes(placed.title) : [])]
      if (res.length > 0) {
        const unitPos = unit ? t.position.get(unit.id)! : Number.POSITIVE_INFINITY
        for (const m of t.nodes) {
          if (m.kind !== 'module' || m === unit || !pickable(m)) continue
          if (unitChain.includes(m)) continue
          if (t.position.get(m.id)! > unitPos) continue
          const d = m.description || ''
          if (realTextLength(d) < SUBSTANTIAL_DESCRIPTION_CHARS) continue
          if (!res.some((re) => re.test(d))) continue
          add(m, 'series-instructions', 'description', `An earlier module’s description explains the same series of assignments; ${why}.`)
          break
        }
      }
    }
  }

  // The instructions as written so far. Two kinds of text, kept apart:
  //  - trusted: the descriptions already picked and the assignment's own instruction documents
  //    (written by the instructor for this item) — what they name is named;
  //  - the page: it also carries whatever surrounds the assignment on screen (course menu, list of
  //    modules), so what only the page names counts only while it names a few items (PAGE_NAMED_MAX).
  const instrNodes = [...byRole.get('instructions')!, ...byRole.get('unit-instructions')!, ...byRole.get('series-instructions')!]
    .filter((p) => p.part === 'description')
    .map((p) => t.byId.get(p.nodeId)!)
  const trustedText = [a.instructionsText || '', ...instrNodes.map((n) => n.description || '')].join('\n')
  const pageOnlyText = a.pageText || ''
  const instrText = `${pageOnlyText}\n${trustedText}`
  interface NameSource {
    norm: string
    /** The text as written (capitals kept): a name is told from a word by its capital. */
    raw: string
    links: CourseLink[]
    authors: AuthorYearRef[]
  }
  const trustedNames: NameSource = {
    norm: phraseNorm(trustedText),
    raw: trustedText,
    links: instrNodes.flatMap((n) => n.descriptionLinks || []),
    authors: authorYearRefsIn(trustedText)
  }
  const pageNames: NameSource = { norm: phraseNorm(pageOnlyText), raw: pageOnlyText, links: a.pageLinks || [], authors: authorYearRefsIn(pageOnlyText) }
  // How many different works each name in the course's listed titles stands on: a name on many
  // works ("Beneria" on five readings) points at none of them
  const worksOfName = new Map<string, Set<string>>()
  for (const n of t.nodes) {
    if (n.kind !== 'file') continue
    for (const names of titleNameParts(n.title)) {
      const k = names.join('\u0000')
      worksOfName.set(k, (worksOfName.get(k) || new Set<string>()).add((n.fileName || n.title).toLowerCase()))
    }
  }
  // Two adjacent words of a title name a work only when they stand on that one listed work and on
  // no module's title (a pair a unit is called by is a topic, not a work)
  const worksOfPair = new Map<string, Set<string>>()
  for (const n of t.nodes) {
    if (n.kind !== 'file') continue
    for (const pair of titleWordPairs(n.title)) worksOfPair.set(pair, (worksOfPair.get(pair) || new Set<string>()).add((n.fileName || n.title).toLowerCase()))
  }
  const moduleTitlesNorm = t.nodes.filter((n) => n.kind === 'module').map((n) => phraseNorm(n.title))
  const pairIsOneWork = (pair: string): boolean => (worksOfPair.get(pair)?.size || 0) === 1 && !moduleTitlesNorm.some((m) => m.includes(` ${pair} `))
  /**
   * Works a text names by a list of short phrases: a bracketed list in which EVERY item carries a
   * word pair that stands on one listed work, each item a different work. One such phrase in
   * running prose proves nothing ("climate change" is a topic everywhere); a whole list that
   * resolves, item by item, is a list of works. The value is the pair each work was called by.
   */
  const listWorks = new Map<NameSource, Map<string, string>>()
  const listWorksIn = (src: NameSource): Map<string, string> => {
    let found = listWorks.get(src)
    if (found) return found
    found = new Map<string, string>()
    for (const items of bracketListsIn(src.raw)) {
      const resolved = new Map<string, string>()
      for (const item of items) {
        const norm = phraseNorm(item)
        const hits = new Map<string, string>()
        for (const [pair, works] of worksOfPair) {
          if (pairIsOneWork(pair) && norm.includes(` ${pair} `)) hits.set([...works][0], pair)
        }
        if (hits.size !== 1) break
        const [work, pair] = [...hits][0]
        if (resolved.has(work)) break
        resolved.set(work, pair)
      }
      if (resolved.size === items.length) for (const [work, pair] of resolved) found.set(work, pair)
    }
    listWorks.set(src, found)
    return found
  }
  // Units named per text: a description naming its own unit ("Module 1 Video Reflection: …" in
  // Module 1's description) is talking about itself, not pointing at other material
  const unitRefs: Array<{ ref: UnitRef; selfIds: Set<string>; fromPage: boolean }> = []
  const chainIds = (x: CourseNode | null): Set<string> => {
    const m = x ? t.moduleOf(x) : null
    return new Set(m ? [m.id, ...t.ancestors(m).map((y) => y.id)] : [])
  }
  for (const ref of namedUnitsIn(a.instructionsText || '')) unitRefs.push({ ref, selfIds: new Set(), fromPage: false })
  for (const x of instrNodes) for (const ref of namedUnitsIn(x.description || '')) unitRefs.push({ ref, selfIds: chainIds(x), fromPage: false })
  const pageUnitRefs = namedUnitsIn(pageOnlyText)

  /** Names written in a text that belong to a listed work of two or more names, all of them written. */
  const jointNames = new Map<NameSource, Set<string>>()
  const jointNamesIn = (src: NameSource): Set<string> => {
    let set = jointNames.get(src)
    if (!set) {
      set = new Set<string>()
      for (const key of worksOfName.keys()) {
        const names = key.split('\u0000')
        if (names.length > 1 && names.every((name) => nameWrittenIn(name, src.raw))) for (const name of names) set.add(name)
      }
      jointNames.set(src, set)
    }
    return set
  }
  // A name a whole series of items goes by ("To-Do List" of "Week 1 To-Do List" … "Week 16 To-Do
  // List") points at none of them: such an item is named only by its whole title, unit and all
  const titlesOfName = new Map<string, Set<string>>()
  for (const n of t.nodes) {
    if (n.kind === 'module') continue
    const k = phraseNorm(nameForLookup(n.title))
    titlesOfName.set(k, (titlesOfName.get(k) || new Set<string>()).add(phraseNorm(n.title)))
  }
  const titleNames = (title: string, src: NameSource): boolean => {
    if (!titleNamedIn(title, src.norm)) return false
    const series = (titlesOfName.get(phraseNorm(nameForLookup(title)))?.size || 0) > SERIES_NAME_MAX
    return !series || src.norm.includes(phraseNorm(title))
  }
  const namedIn = (n: CourseNode, src: NameSource): string | null => {
    if (src.links.some((l) => nodeAddresses(n).some((u) => isSameItemAddress(u, l.href)))) return 'The instructions link to it.'
    if (titleNames(n.title, src) || (n.fileName && titleNamedIn(n.fileName, src.norm))) return 'The instructions name it by title.'
    const ay = src.authors.length > 0 ? matchesAuthorYear(n, src.authors) : null
    if (ay) return `The instructions cite ${ay.surnames[0]} (${ay.year}).`
    if (n.kind === 'file') {
      for (const names of titleNameParts(n.title)) {
        if ((worksOfName.get(names.join('\u0000'))?.size || 0) > NAME_WORKS_MAX) continue
        // "Quillfeather and Marlowe" is their joint work, not also everything by Quillfeather alone
        if (names.length === 1 && jointNamesIn(src).has(names[0])) continue
        if (names.every((name) => nameWrittenIn(name, src.raw))) return `The instructions name ${names.join(' and ')}, as its listed title does.`
      }
      const pair = listWorksIn(src).get((n.fileName || n.title).toLowerCase())
      if (pair) return `The instructions list it by two words of its title (“${pair}”), in a list whose every item is one listed work.`
    }
    return null
  }
  // Does the page name a few things, or everything? Count what only the page names.
  const pageOnlyNamed = new Set<string>()
  for (const n of t.nodes) {
    if (!pickable(n) || n.kind === 'module') continue
    if (!namedIn(n, trustedNames) && namedIn(n, pageNames)) pageOnlyNamed.add(n.id)
  }
  const pageUnitModules = new Set<string>()
  for (const ref of pageUnitRefs) for (const m of modulesForUnit(t, ref)) pageUnitModules.add(m.id)
  const pageIsMenu = pageOnlyNamed.size > PAGE_NAMED_MAX || pageUnitModules.size > PAGE_NAMED_MAX
  if (!pageIsMenu) for (const ref of pageUnitRefs) unitRefs.push({ ref, selfIds: new Set(), fromPage: true })

  /** Why the instructions name this node, or null. */
  const namedBy = (n: CourseNode): string | null => namedIn(n, trustedNames) ?? (pageIsMenu ? null : namedIn(n, pageNames))

  // ── rubric
  const aWords = new Set(significantWords(a.title))
  for (const n of t.nodes) {
    if (!n.readable || !pickable(n) || n.kind === 'link' || !RUBRIC_TITLE_RE.test(n.title)) continue
    if (unit && t.isWithin(n, unit)) {
      add(n, 'rubric', 'content', 'A rubric in the assignment’s module.')
      continue
    }
    const named = namedBy(n)
    if (named || (/\brubric\b/i.test(instrText) && sharesTitleWords(n.title, aWords))) {
      add(n, 'rubric', 'content', named ? `A rubric the instructions point to. ${named}` : 'A rubric that shares the assignment’s title words.')
      continue
    }
    const atCourseLevel = !t.ancestors(n).some((x) => x.kind === 'module')
    if (atCourseLevel && sharesTitleWords(n.title, aWords)) add(n, 'rubric', 'content', 'A course-level rubric for this kind of assignment (shares its title words).')
  }

  // ── named
  const excludedModules = new Set<string>(unitChain.map((m) => m.id))
  const namedLinkNodes: CourseNode[] = []
  for (const n of t.nodes) {
    if (!pickable(n) || n.kind === 'module') continue
    const why = namedBy(n)
    if (!why) continue
    if (n.kind === 'link') {
      namedLinkNodes.push(n)
      continue
    }
    if (n.kind !== 'file' && n.kind !== 'other') add(n, 'named', 'description', why)
    add(n, 'named', 'content', why)
  }
  for (const { ref, selfIds } of unitRefs) {
    const mods = modulesForUnit(t, ref).filter((m) => !excludedModules.has(m.id) && !selfIds.has(m.id))
    const label = `${ref.label[0].toUpperCase()}${ref.label.slice(1)} ${ref.n}`
    for (const m of mods) {
      for (const n of t.descendants(m)) {
        if (n.kind === 'link') {
          if (pickable(n) && !namedLinkNodes.includes(n)) namedLinkNodes.push(n)
          continue
        }
        add(n, 'named', 'content', `The instructions name ${label}; this is material of that unit.`)
      }
    }
    // A document carrying the unit in its own title ("Chapter 7 Lecture Slides")
    for (const n of t.nodes) {
      if (n.kind !== 'file') continue
      const home = t.moduleOf(n)
      if (home && (selfIds.has(home.id) || excludedModules.has(home.id))) continue
      if (unitRefsIn(n.title).some((r) => r.n === ref.n && r.label === ref.label)) {
        add(n, 'named', 'content', `The instructions name ${label}; this document is titled for it.`)
      }
    }
  }

  // ── unit-material
  // The unit is the nearest module around the assignment that holds documents: an assignment often
  // sits in a folder of its own inside its week, with the week's readings in sibling folders.
  // A folder that holds only the assignment's own handout is not that unit: the week around it is.
  const ownDocIds = new Set(byRole.get('instructions')!.filter((x) => x.part === 'content').map((x) => x.nodeId))
  const allFiles = t.nodes.filter((n) => n.kind === 'file' && n.readable && pickable(n)).length
  let scope: CourseNode | null = null
  for (const m of unitChain) {
    const files = t.descendants(m).filter((n) => n.kind === 'file' && n.readable && pickable(n) && !ownDocIds.has(n.id)).length
    if (files === 0) continue
    // Widening past the assignment's own module: a module that holds most of the course is the
    // course itself, not this assignment's unit
    if (m !== unit && allFiles > 8 && files > allFiles * UNIT_SCOPE_MAX_SHARE) break
    scope = m
    break
  }
  if (scope) {
    const why = scope === unit ? 'Material in the assignment’s own module.' : `Material of the assignment’s unit (“${scope.title.slice(0, 60)}”).`
    for (const n of t.descendants(scope)) {
      if (n.kind !== 'file') continue
      add(n, 'unit-material', 'content', why)
    }
  }

  // ── what the Course Model says the task covers: the documents that hold its concepts, wherever they sit
  // Only where the course's own structure placed the task nowhere (no unit, no named material): a word
  // shared with a far-off module is a weaker sign than where the instructor put the task. At most a few,
  // best first: the documents the task is about, not the course
  const placedByStructure = byRole.get('named')!.length + byRole.get('unit-material')!.length + namedLinkNodes.length > 0
  let coveredPicked = 0
  for (const id of placedByStructure ? [] : a.coveredNodeIds ?? []) {
    if (coveredPicked >= COVERED_PICKS_MAX) break
    const n = t.byId.get(id)
    if (n && n.kind === 'file' && add(n, 'unit-material', 'content', 'Holds concepts the task covers (the course’s concepts and objectives).')) coveredPicked++
  }

  // ── the course so far (offered, not picked: the packer decides, course-first-grounding.ts)
  const courseSoFar = courseSoFarFor(t, placed, unitChain, (n) => pickable(n) && !taken.has(`${n.id}\u0000content`))
  const courseLevel = !scope && unitRefs.length === 0

  // ── syllabus
  const syllabi = t.nodes.filter(
    (n) => (n.kind === 'file' || n.kind === 'other') && n.readable && pickable(n) && (SYLLABUS_TITLE_RE.test(n.title) || SYLLABUS_TITLE_RE.test(n.fileName || ''))
  )
  if (syllabi.length > 0) {
    const s = [...syllabi].sort((x, y) => t.depth(x) - t.depth(y) || t.position.get(x.id)! - t.position.get(y.id)!)[0]
    add(s, 'syllabus', 'content', 'The course syllabus (course rules and expectations).')
  }

  // Order: role, then tree order inside the role (instruction picks keep the order they were found in)
  const picks: CoursePick[] = []
  for (const role of PICK_ROLE_ORDER) {
    const list = byRole.get(role)!
    if (role === 'named' || role === 'unit-material' || role === 'rubric') {
      list.sort((x, y) => t.position.get(x.nodeId)! - t.position.get(y.nodeId)! || (x.part === 'description' ? -1 : 1))
    }
    picks.push(...list)
  }

  // ── outside links
  const outsideLinks: CourseSelection['outsideLinks'] = []
  const seenHref = new Set<string>()
  const pushLink = (l: CourseLink, fromNodeId: string): void => {
    if (outsideLinks.length >= MAX_OUTSIDE_LINK_CANDIDATES) return
    const href = carriedOutsideAddress((l.href || '').trim(), tree.courseUrl)
    if (!href || !isOutsideMaterialLink({ text: l.text, href }, tree.courseUrl)) return
    const k = href.split('#')[0].replace(/\/+$/, '').toLowerCase()
    if (seenHref.has(k)) return
    seenHref.add(k)
    outsideLinks.push({ text: (l.text || '').trim(), href, fromNodeId })
  }
  for (const n of [placed, ...unitChain]) {
    if (!n || !pickable(n)) continue
    for (const l of n.descriptionLinks || []) pushLink(l, n.id)
  }
  for (const n of namedLinkNodes) if (n.url) pushLink({ text: n.title, href: n.url }, n.id)
  const linkScope = scope ?? unit
  if (linkScope) {
    for (const n of t.descendants(linkScope)) if (n.kind === 'link' && pickable(n) && n.url) pushLink({ text: n.title, href: n.url }, n.id)
  }
  // A link in the page's chrome (its menu, its footer, the editor's own bar) is not what the instructions point at
  for (const l of a.pageLinks || []) if (!l.chrome) pushLink(l, ASSIGNMENT_PAGE_ID)

  // ── what the instructions name (reported, not picked: the picks above are unchanged by this).
  // The assignment's own instruction items are not "named material" even when the page shows
  // their titles.
  const ownInstructionIds = new Set(
    [...byRole.get('instructions')!, ...byRole.get('unit-instructions')!, ...byRole.get('series-instructions')!].map((p) => p.nodeId)
  )
  const named: CourseSelection['named'] = []
  for (const n of t.nodes) {
    if (!pickable(n) || n.kind === 'module' || n === placed || ownInstructionIds.has(n.id)) continue
    const why = namedBy(n)
    if (!why) continue
    const href = n.kind === 'link' && n.url ? carriedOutsideAddress(n.url.trim(), tree.courseUrl) : ''
    named.push({ nodeId: n.id, title: (n.title || n.fileName || '').replace(/\s+/g, ' ').trim(), why, ...(href ? { href } : {}) })
  }

  // What became a pick after the course so far was listed (the syllabus) is not offered twice
  const soFarIds = courseSoFar.nodeIds.filter((id) => !taken.has(`${id}\u0000content`))
  // The assignment's title, its instructions in the course, and its own page unless that page is a
  // menu (the rule naming follows above): a menu names every topic of the course
  const topicShare = topicShareOf(t, soFarIds, `${a.title}\n${trustedText}${pageIsMenu ? '' : `\n${pageOnlyText}`}`)
  // Read in the order they are packed: the documents that share the assignment's topic first (stable
  // sort: nearest unit first among equals), so a read limit never stops before the on-topic ones
  const readOrder = [...soFarIds].sort((x, y) => (topicShare[y] || 0) - (topicShare[x] || 0))
  return { placement, picks, outsideLinks, named, courseSoFar: { nodeIds: readOrder, upTo: courseSoFar.upTo, courseLevel, topicShare } }
}

/** `fromNodeId` of an outside link found on the assignment's own page. */
export const ASSIGNMENT_PAGE_ID = 'assignment-page'

/** The rubric's own words (rubric words removed) overlap the assignment's title enough. */
function sharesTitleWords(rubricTitle: string, assignmentWords: Set<string>): boolean {
  const rw = [...new Set(significantWords(nameForLookup(rubricTitle)).filter((w) => !RUBRIC_WORDS.has(w)))]
  if (rw.length === 0) return false
  const shared = rw.filter((w) => assignmentWords.has(w)).length
  return shared === rw.length || shared >= 2
}
