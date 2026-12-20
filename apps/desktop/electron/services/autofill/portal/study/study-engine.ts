/**
 * Study sessions and the weak-spot cheat sheet (PLAN.md S4).
 *
 * Both are made from what the Course Brain already holds (portal/course-model/concept-store.ts)
 * and what the learner profile knows about the student (portal/study/learner-profile.ts):
 *
 *  1. Topics. A course's topics are its units, in course order; an entry with no unit belongs to
 *     the course as a whole.
 *  2. A session. The topics the student is forgetting come first, then the new ones. Each topic
 *     is studied in the formats its level and the kind of course call for (explained and shown
 *     when new, shown and asked when shaky, only asked when solid), inside the minutes of one
 *     sitting and the format mix of the course. Every card is made of the words of one or two
 *     knowledge entries and carries their sources: nothing in a session is invented.
 *  3. A cheat sheet. One page: the weakest topics get the most lines, a solid topic gets a line
 *     only when room is left; the student's own notes and starred entries go first; every line
 *     names its source.
 *
 * Pure and local: no model, no network, no `electron` import. The files are written by
 * portal/study/study-export.ts.
 */
import { clipAtWord } from '../course-model/concept-distill'
import type { CourseKnowledgeIndex, KnowledgeCitation, KnowledgeEntry, KnowledgeItemKind } from '../course-model/concept-types'
import {
  courseTypeOf,
  formatsFor,
  sessionRecipe,
  studyQueue,
  MAX_SESSION_MINUTES,
  MIN_SESSION_MINUTES,
  type CourseProfile,
  type CourseType,
  type MasteryLevel,
  type QueuedTopic,
  type StudyFormat
} from './learner-profile'
import type { StudyTopic } from './study-planner'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. Topics
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The topic of what belongs to no unit (also the study plan's one topic when a course has none). */
export const WHOLE_COURSE_TOPIC = '*'
/** A unit with this many entries is a topic of size 1 in the study plan. */
export const TOPIC_ENTRIES_FOR_SIZE_ONE = 6

const keyOf = (s: string): string =>
  (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')

/** The topic a knowledge entry or a note belongs to. */
export const topicIdOf = (e: { unitId?: string; unitTitle?: string }): string => e.unitId || (e.unitTitle && keyOf(e.unitTitle) ? `unit:${keyOf(e.unitTitle)}` : WHOLE_COURSE_TOPIC)

/** An entry a session or a sheet may use: it says something and names where it comes from. */
const usable = (e: KnowledgeEntry): boolean => Boolean(e.title && e.summary && e.citations.length > 0)

/**
 * The course's topics, in the order the course gave them (the order its sources were read in),
 * each as large as its share of the knowledge (half a topic to two).
 */
export function topicsOfCourse(index: CourseKnowledgeIndex): StudyTopic[] {
  const seen = new Map<string, { title: string; n: number }>()
  for (const e of index.entries) {
    if (!usable(e)) continue
    const id = topicIdOf(e)
    const row = seen.get(id)
    if (row) row.n++
    else seen.set(id, { title: id === WHOLE_COURSE_TOPIC ? index.courseName : e.unitTitle || index.courseName, n: 1 })
  }
  return [...seen.entries()].map(([id, t]) => ({ id, title: t.title, size: Math.min(2, Math.max(0.5, Math.round((t.n / TOPIC_ENTRIES_FOR_SIZE_ONE) * 2) / 2)) }))
}

/**
 * The topic a note belongs to: its unit's; a note that names its unit by title alone joins the
 * topic of that title when the course has one.
 */
export function noteTopicId(topics: readonly StudyTopic[], note: { unitId?: string; unitTitle?: string }): string {
  if (note.unitId || !note.unitTitle) return topicIdOf(note)
  return topics.find((t) => keyOf(t.title) === keyOf(note.unitTitle!))?.id ?? topicIdOf(note)
}

export const entriesOfTopic = (index: CourseKnowledgeIndex, topicId: string): KnowledgeEntry[] => index.entries.filter((e) => usable(e) && topicIdOf(e) === topicId)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. A session
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface StudyCard {
  id: string
  topicId: string
  format: StudyFormat
  /** What the student sees first: the thing explained, the term, the problem, the sentence with a gap. */
  front: string
  /** Shown with it, nothing asked: the explanation, the example worked through. */
  body?: string
  /** Shown when the student asks for the answer. */
  back?: string
  /** Two positions side by side (`compare-arguments`). */
  sides?: Array<{ title: string; text: string }>
  /** The knowledge entries the words come from, and where those come from. Never empty. */
  entryIds: string[]
  citations: KnowledgeCitation[]
  minutes: number
}

export interface StudySession {
  course: string
  courseType: CourseType
  depth: 'plain' | 'standard'
  /** Minutes asked for, and minutes the cards add up to. */
  minutes: number
  plannedMinutes: number
  /** The topics the cards cover, in the order they are studied, with why each is there. */
  topics: Array<{ topicId: string; title: string; level: MasteryLevel; why: QueuedTopic['why'] }>
  cards: StudyCard[]
  createdAt: number
}

/** Minutes one card of a format takes. */
export const CARD_MINUTES: Record<StudyFormat, number> = { explain: 3, 'worked-example': 4, 'practice-problem': 6, flashcard: 1, quiz: 1, 'compare-arguments': 5 }
/** Cards of one format a topic gets each time round (short formats come in runs). */
const CARDS_PER_ROUND: Record<StudyFormat, number> = { explain: 1, 'worked-example': 1, 'practice-problem': 1, flashcard: 3, quiz: 3, 'compare-arguments': 1 }
/** A format may take this much more than its share of the sitting before it is held back. */
export const MIX_SLACK = 1.5
/** A format the mix gives little or nothing still gets this share (one card must fit). */
const MIN_FORMAT_SHARE = 0.1
/** The gap of a quiz card. */
export const QUIZ_GAP = '_____'

/** The kinds of entry a format is best made of, best first; any other kind after them. */
const KINDS_FOR: Record<StudyFormat, KnowledgeItemKind[]> = {
  explain: ['concept', 'definition', 'argument', 'exam-topic', 'formula'],
  'worked-example': ['worked-example', 'formula'],
  'practice-problem': ['worked-example', 'formula'],
  flashcard: ['definition', 'formula', 'concept', 'exam-topic'],
  quiz: ['definition', 'concept', 'formula', 'exam-topic'],
  'compare-arguments': ['argument']
}
/** Formats made only of their own kinds of entry (a definition is not a worked example). */
const STRICT_FORMATS = new Set<StudyFormat>(['worked-example', 'practice-problem', 'compare-arguments'])

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The entry's text with its detail, when the detail adds something. */
const fullText = (e: KnowledgeEntry): string => (e.detail && !e.summary.includes(e.detail) ? `${e.summary}\n${e.detail}` : e.summary)

const wordRe = (term: string, flags: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term.trim())}(?![\\p{L}\\p{N}])`, flags)

/**
 * A sentence of the entry with one telling word taken out, and that word: the entry's own title
 * when the sentence carries it, else its longest keyword of five letters or more. null when the
 * sentence carries neither (the card then asks for the whole of it, like a flashcard). The word
 * is hidden wherever it stands in the sentence. `shownAbove`: what the card shows above the
 * question; a word it shows is never the one hidden.
 */
export function gapOf(entry: KnowledgeEntry, shownAbove = ''): { front: string; back: string } | null {
  const terms = [entry.title, ...[...entry.keywords].sort((a, b) => b.length - a.length)].filter((t) => t && t.trim().length >= 5)
  for (const term of terms) {
    if (shownAbove && wordRe(term, 'iu').test(shownAbove)) continue
    const re = wordRe(term, 'giu')
    const found = entry.summary.match(re)
    if (!found) continue
    // Every place the word stands is hidden; what is left must still be a question
    const front = entry.summary.replace(re, QUIZ_GAP)
    if (front.replace(new RegExp(escapeRe(QUIZ_GAP), 'g'), '').trim().length < 20) continue
    return { front, back: found[0] }
  }
  return null
}

/** The title is the start of its own text: an example, or a reading's claim, is named by its first words. */
export function namedByOwnWords(title: string, text: string): boolean {
  const start = title.replace(/[\s.…]+$/u, '').toLowerCase()
  return start.length > 0 && text.toLowerCase().startsWith(start)
}

/** A card that only shows: the title over the text. An entry named by its own first words is shown once, not twice. */
function shown(title: string, text: string): { front: string; body?: string } {
  return namedByOwnWords(title, text) ? { front: text } : { front: title, body: text }
}

export function cardOf(format: StudyFormat, topicId: string, entries: KnowledgeEntry[], depth: 'plain' | 'standard'): StudyCard | null {
  const e = entries[0]
  if (!e) return null
  const base = { id: `${e.id}:${format}`, topicId, format, entryIds: [e.id], citations: e.citations.slice(0, 2), minutes: CARD_MINUTES[format] }
  switch (format) {
    case 'explain':
      return { ...base, ...shown(e.title, depth === 'plain' ? e.summary : fullText(e)) }
    case 'worked-example':
      return { ...base, ...shown(e.title, fullText(e)) }
    case 'practice-problem':
      return { ...base, front: e.title, back: fullText(e) }
    case 'flashcard':
      return { ...base, front: e.title, back: e.summary }
    case 'quiz': {
      const gap = gapOf(e)
      return gap ? { ...base, ...gap } : { ...base, front: e.title, back: e.summary }
    }
    case 'compare-arguments': {
      const other = entries[1]
      if (!other) return null
      return {
        ...base,
        id: `${e.id}+${other.id}:${format}`,
        front: `${e.title} / ${other.title}`,
        sides: [e, other].map((x) => ({ title: x.title, text: x.summary })),
        entryIds: [e.id, other.id],
        citations: [e.citations[0], other.citations[0]]
      }
    }
  }
}

/** A topic's entries for a format: starred first, then the format's own kinds in their order. */
function entriesFor(format: StudyFormat, entries: readonly KnowledgeEntry[]): KnowledgeEntry[] {
  const order = KINDS_FOR[format]
  const rank = (e: KnowledgeEntry): number => {
    const i = order.indexOf(e.kind)
    return i < 0 ? order.length : i
  }
  return entries
    .filter((e) => !STRICT_FORMATS.has(format) || order.includes(e.kind))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Number(Boolean(b.e.starred)) - Number(Boolean(a.e.starred)) || rank(a.e) - rank(b.e) || a.i - b.i)
    .map((x) => x.e)
}

/**
 * One sitting. `topicIds` narrows it to the topics of today's study block (the plan's one topic
 * `*` and an empty list both mean the whole course); `minutes` overrides the student's usual
 * sitting. A course with nothing in its Course Brain gives a session with no cards.
 */
export function buildStudySession(p: { index: CourseKnowledgeIndex; profile: CourseProfile; nowMs: number; topicIds?: readonly string[]; minutes?: number }): StudySession {
  const type = courseTypeOf(p.index.entries.filter(usable)).type
  const prefs = p.profile.prefs
  const recipe = sessionRecipe(type, prefs)
  const minutes = Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, Math.round(p.minutes ?? recipe.sessionMinutes)))
  const all = topicsOfCourse(p.index)
  const narrowed = p.topicIds && p.topicIds.length > 0 && !p.topicIds.includes(WHOLE_COURSE_TOPIC) ? all.filter((t) => p.topicIds!.includes(t.id)) : all
  const topics = narrowed.length > 0 ? narrowed : all
  const titleOf = new Map(topics.map((t) => [t.id, t.title]))
  const queue = studyQueue(topics.map((t) => t.id), p.profile.mastery, p.nowMs)

  const shareOf = new Map(recipe.mix.map((m) => [m.format, m.share]))
  const limitOf = (f: StudyFormat): number => Math.max(CARD_MINUTES[f], Math.max(shareOf.get(f) ?? 0, MIN_FORMAT_SHARE) * minutes * MIX_SLACK)
  const spent = new Map<StudyFormat, number>()
  // Formats made of the same entries share what they used: the problem to solve is never the
  // example just worked through, the gap card never the flashcard just turned
  const familyOf = (f: StudyFormat): StudyFormat => (f === 'practice-problem' ? 'worked-example' : f === 'quiz' ? 'flashcard' : f)
  const usedBy = new Map<StudyFormat, Set<string>>()
  const cards: StudyCard[] = []
  const covered: StudySession['topics'] = []
  let total = 0

  // Topic by topic, weakest first; when minutes are left after the last one, round again with
  // entries not used yet
  for (let round = 0; round < 6 && total < minutes; round++) {
    let added = 0
    for (const q of queue) {
      if (total >= minutes) break
      const entries = entriesOfTopic(p.index, q.topicId)
      for (const format of formatsFor(type, q.level, prefs)) {
        const used = usedBy.get(familyOf(format)) ?? new Set<string>()
        usedBy.set(familyOf(format), used)
        for (let n = 0; n < CARDS_PER_ROUND[format]; n++) {
          const cost = CARD_MINUTES[format]
          if (total + cost > minutes && cards.length > 0) break
          if ((spent.get(format) ?? 0) + cost > limitOf(format)) break
          const free = entriesFor(format, entries).filter((e) => !used.has(e.id))
          const card = cardOf(format, q.topicId, free, recipe.depth)
          if (!card) break
          for (const id of card.entryIds) used.add(id)
          cards.push(card)
          spent.set(format, (spent.get(format) ?? 0) + cost)
          total += cost
          added++
          if (!covered.some((t) => t.topicId === q.topicId)) covered.push({ topicId: q.topicId, title: titleOf.get(q.topicId) || q.topicId, level: q.level, why: q.why })
        }
      }
    }
    if (added === 0) break
  }
  // Cards of one topic stay together, in the order the topics were first studied
  const orderOf = new Map(covered.map((t, i) => [t.topicId, i]))
  const sorted = cards.map((c, i) => ({ c, i })).sort((a, b) => orderOf.get(a.c.topicId)! - orderOf.get(b.c.topicId)! || a.i - b.i)
  return { course: p.index.courseName, courseType: type, depth: recipe.depth, minutes, plannedMinutes: total, topics: covered, cards: sorted.map((x) => x.c), createdAt: p.nowMs }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. A cheat sheet
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CheatSheetLine {
  /** The term, the formula's name, the note's title; empty when the text says it all. */
  label: string
  text: string
  kind: KnowledgeItemKind | 'note'
  /** 1-based place in the sheet's `sources`; 0 for the student's own note. */
  source: number
  page?: number
}

export interface CheatSheetSection {
  topicId: string
  heading: string
  level: MasteryLevel
  lines: CheatSheetLine[]
}

export interface CheatSheet {
  course: string
  title: string
  /** Weakest topic first. */
  sections: CheatSheetSection[]
  /** Titles of the course sources the lines come from. */
  sources: string[]
  /** Room taken, counted in whole rows of a column (`CHEAT_SHEET_ROW_CHARS` characters a row). */
  chars: number
  /** Lines that would have gone on a longer sheet. */
  leftOut: number
  createdAt: number
}

/** Characters one row of a column holds, and the rows of a page's two columns under its title. */
export const CHEAT_SHEET_ROW_CHARS = 66
const CHEAT_SHEET_ROWS = 120
/**
 * What one page holds. A line takes whole rows, so forty short formulas fill a page as surely as
 * fifteen long definitions; the export still checks the page count of what it printed.
 */
export const CHEAT_SHEET_MAX_CHARS = CHEAT_SHEET_ROWS * CHEAT_SHEET_ROW_CHARS
/** The longest line; a longer summary is cut at a word. */
export const CHEAT_SHEET_LINE_MAX = 190
/** What a line carries beside its words: its source tag. */
const LINE_OVERHEAD = 10
/** A heading's row and the space above it. */
const HEADING_COST = Math.round(1.5 * CHEAT_SHEET_ROW_CHARS)
const rowsCost = (chars: number): number => Math.ceil(chars / CHEAT_SHEET_ROW_CHARS) * CHEAT_SHEET_ROW_CHARS

/** Lines a topic gets the first time round and each time after, by why it is studied. */
const SHEET_QUOTA: Record<QueuedTopic['why'], [number, number]> = { forgetting: [3, 2], new: [2, 1], due: [1, 1], 'keep-fresh': [0, 1] }
/** What goes on a sheet first within a topic. */
const SHEET_KIND_ORDER: KnowledgeItemKind[] = ['formula', 'definition', 'exam-topic', 'concept', 'argument', 'worked-example']

/**
 * The one-page sheet. `topicIds` narrows it to an exam's topics (empty or `*`: the whole course).
 * A shaky topic not yet due still gets its line the first time round: it is a weak spot.
 */
export function buildCheatSheet(p: { index: CourseKnowledgeIndex; profile: CourseProfile; nowMs: number; title?: string; topicIds?: readonly string[]; maxChars?: number }): CheatSheet {
  const maxChars = Math.max(400, p.maxChars ?? CHEAT_SHEET_MAX_CHARS)
  const all = topicsOfCourse(p.index)
  // A topic the student wrote a note for is on the sheet even when the course gave it no entry
  for (const n of p.index.studentNotes) {
    const id = noteTopicId(all, n)
    if (!all.some((t) => t.id === id)) all.push({ id, title: id === WHOLE_COURSE_TOPIC ? p.index.courseName : n.unitTitle || p.index.courseName })
  }
  const narrowed = p.topicIds && p.topicIds.length > 0 && !p.topicIds.includes(WHOLE_COURSE_TOPIC) ? all.filter((t) => p.topicIds!.includes(t.id)) : all
  const topics = narrowed.length > 0 ? narrowed : all
  const queue = studyQueue(topics.map((t) => t.id), p.profile.mastery, p.nowMs)
  const title = (p.title || `${p.index.courseName} — cheat sheet`).trim()

  const sources: string[] = []
  const sourceNo = (c: KnowledgeCitation): number => {
    const at = sources.indexOf(c.sourceTitle)
    if (at >= 0) return at + 1
    sources.push(c.sourceTitle)
    return sources.length
  }
  // Every line each topic could give, best first: the student's notes, starred entries, then by kind
  const waiting = new Map<string, Array<() => CheatSheetLine>>()
  for (const t of topics) {
    const notes = p.index.studentNotes.filter((n) => noteTopicId(all, n) === t.id && n.body.trim())
    const entries = entriesOfTopic(p.index, t.id)
      .map((e, i) => ({ e, i }))
      .sort((a, b) => Number(Boolean(b.e.starred)) - Number(Boolean(a.e.starred)) || SHEET_KIND_ORDER.indexOf(a.e.kind) - SHEET_KIND_ORDER.indexOf(b.e.kind) || a.i - b.i)
      .map((x) => x.e)
    waiting.set(t.id, [
      ...notes.map((n) => (): CheatSheetLine => ({ label: clipAtWord(n.title, 60), text: clipAtWord(n.body, CHEAT_SHEET_LINE_MAX), kind: 'note', source: 0 })),
      ...entries.map((e) => (): CheatSheetLine => {
        const text = e.kind === 'formula' && e.detail ? e.detail : e.summary
        // An entry named by its own first words is written once: the line has no label
        const named = shown(e.title, text).body !== undefined
        return { label: named ? clipAtWord(e.title, 60) : '', text: clipAtWord(text, CHEAT_SHEET_LINE_MAX), kind: e.kind, source: sourceNo(e.citations[0]), ...(e.citations[0].page ? { page: e.citations[0].page } : {}) }
      })
    ])
  }

  const sections = new Map<string, CheatSheetSection>()
  const headingOf = new Map(topics.map((t) => [t.id, t.title]))
  let chars = 2 * HEADING_COST
  // A topic whose next line does not fit takes no more; a shorter line of another topic still may
  const closed = new Set<string>()
  // The sources run under both columns: a character there takes half the room
  const sourcesBefore = (): number => Math.ceil(sources.reduce((a, s) => a + s.length + 6, 0) / 2)
  for (let round = 0; round < 400; round++) {
    let added = 0
    for (const q of queue) {
      if (closed.has(q.topicId)) continue
      const list = waiting.get(q.topicId) || []
      // A shaky topic is a weak spot whether or not its next look is due
      const quota = round === 0 && q.why === 'keep-fresh' && q.level === 'shaky' ? 1 : SHEET_QUOTA[q.why][round === 0 ? 0 : 1]
      for (let n = 0; n < quota && list.length > 0; n++) {
        const before = sourcesBefore()
        const sourceCount = sources.length
        const line = list[0]()
        const section = sections.get(q.topicId)
        const cost = rowsCost(line.label.length + line.text.length + LINE_OVERHEAD) + (section ? 0 : HEADING_COST) + (sourcesBefore() - before)
        if (chars + cost > maxChars) {
          // The source this line would have added goes with it
          sources.length = sourceCount
          closed.add(q.topicId)
          break
        }
        list.shift()
        if (section) section.lines.push(line)
        else sections.set(q.topicId, { topicId: q.topicId, heading: headingOf.get(q.topicId) || q.topicId, level: q.level, lines: [line] })
        chars += cost
        added++
      }
    }
    // The first time round gives nothing to a topic that is solid: a course the student knows
    // well still gets its sheet from the rounds after it
    if (added === 0 && round > 0) break
  }
  const leftOut = [...waiting.values()].reduce((a, l) => a + l.length, 0)
  // Sections in the order of the queue: the weakest topic first
  const ordered = queue.map((q) => sections.get(q.topicId)).filter((s): s is CheatSheetSection => Boolean(s))
  return { course: p.index.courseName, title, sections: ordered, sources, chars, leftOut, createdAt: p.nowMs }
}

/** The words the sheet uses for a level. */
export const LEVEL_WORDS: Record<MasteryLevel, string> = { unseen: 'not studied yet', shaky: 'needs work', solid: 'solid' }

/** The source tag at the end of a line: "[2, p. 14]", "[my note]". */
export const sourceTagOf = (line: CheatSheetLine): string => (line.source === 0 ? '[my note]' : `[${line.source}${line.page ? `, p. ${line.page}` : ''}]`)

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The sheet as one self-contained page of HTML for printing: Letter, two columns, small type, no
 * script, nothing fetched.
 */
export function cheatSheetHtml(sheet: CheatSheet): string {
  const sections = sheet.sections
    .map(
      (s) =>
        `<section><h2>${esc(s.heading)} <span class="lvl">${esc(LEVEL_WORDS[s.level])}</span></h2>` +
        s.lines.map((l) => `<p class="${l.kind === 'note' ? 'note' : 'line'}">${l.label ? `<b>${esc(l.label)}</b> ` : ''}${esc(l.text)} <span class="src">${esc(sourceTagOf(l))}</span></p>`).join('') +
        `</section>`
    )
    .join('')
  const sources = sheet.sources.length ? `<p class="sources"><b>Sources</b> ${sheet.sources.map((s, i) => `[${i + 1}] ${esc(s)}`).join(' · ')}</p>` : ''
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(sheet.title)}</title><style>` +
    `@page{size:Letter;margin:0.45in}` +
    `*{box-sizing:border-box}html,body{margin:0;padding:0}` +
    `body{font:8.5pt/1.28 Helvetica,Arial,sans-serif;color:#111827}` +
    `h1{font-size:13pt;margin:0 0 6pt;padding-bottom:3pt;border-bottom:1.2pt solid #111827}` +
    `.cols{column-count:2;column-gap:16pt}` +
    `section{margin:0 0 6pt}` +
    `h2{font-size:9.5pt;margin:0 0 2pt;color:#0f172a;break-after:avoid}` +
    `.lvl{font-weight:400;font-size:7.5pt;color:#475569}` +
    `p{margin:0 0 2pt;break-inside:avoid}` +
    `.note{background:#f1f5f9;padding:1pt 3pt}` +
    `.src{color:#64748b;font-size:7pt;white-space:nowrap}` +
    `.sources{margin-top:6pt;padding-top:3pt;border-top:0.6pt solid #94a3b8;font-size:7pt;color:#475569}` +
    `</style></head><body><h1>${esc(sheet.title)}</h1><div class="cols">${sections}</div>${sources}</body></html>`
  )
}

/** The sheet as headed paragraphs, for the Word file (portal/study/study-export.ts). */
export function cheatSheetOutline(sheet: CheatSheet): Array<{ heading: string; paragraphs: string[] }> {
  return sheet.sections.map((s) => ({ heading: `${s.heading} (${LEVEL_WORDS[s.level]})`, paragraphs: s.lines.map((l) => `${l.label ? `${l.label}: ` : ''}${l.text} ${sourceTagOf(l)}`) }))
}
