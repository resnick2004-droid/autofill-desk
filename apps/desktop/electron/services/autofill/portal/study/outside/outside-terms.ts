/**
 * Which concepts of a course are thinly covered, and what to look up for each. Rules only, no model.
 *
 * The Course Model's entries are rule-made from real pages and their titles are noisy ("Gender and
 * Development - Beneria (36 pp): WID emerged from…", "Week 6: Lecture Video and Slides"). A title is cut
 * down to the term it names, a term that is not a name for anything is dropped, and entries about the same
 * term are counted together. A term is thin when the course says little about it. No `electron` import.
 */
import type { CourseKnowledgeIndex, KnowledgeEntry } from '../../course-model/concept-types'

/** A term the course holds fewer entries than this about is thin... */
export const THIN_ENTRIES = 3
/** ...and so is one whose entries together hold fewer characters than this. */
export const THIN_CHARS = 600
/** Most words a term may have: a longer title is a sentence, not a name. */
const MAX_TERM_WORDS = 8

export interface ThinTerm {
  /** Lower-case key the cache and the grouping use. */
  key: string
  /** What the student sees and what is looked up. */
  term: string
  entries: number
  chars: number
}

const WEEKLY_RE = /^(?:week|module|unit|chapter|lesson|session|topic|part)\s*\d+\b/i
/** Words that name nothing on their own; a term made only of these is not a concept. */
const GENERIC = new Set(
  ['this', 'that', 'introduction', 'intro', 'overview', 'lecture', 'lectures', 'video', 'videos', 'slides', 'slide', 'notes', 'reading', 'readings', 'assigned', 'summary', 'review', 'content', 'page', 'lesson', 'course', 'class', 'week', 'module', 'unit', 'chapter', 'assignment', 'quiz', 'exam', 'test', 'discussion', 'syllabus', 'example', 'examples', 'and', 'the', 'of', 'to', 'for', 'a', 'an', 'in', 'on', 'with', 'part', 'lo', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'first', 'second', 'third']
)
/**
 * Words a clause carries and a name for something does not. The distiller sometimes keeps a sentence's
 * first words as a definition's title ("His wife agrees", "These countries have several things in common");
 * those are not concepts and are not looked up. Kept to function words, so no subject word is ever refused.
 */
const CLAUSE_WORDS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'may', 'might', 'should', 'must', 'do', 'does', 'did', 'not', 'it', 'he', 'she', 'his', 'her', 'we', 'our', 'they', 'their', 'them', 'this', 'these', 'those', 'that', 'but', 'if', 'because', 'which', 'who', 'what', 'when', 'where', 'there', 'here', 'so', 'then', 'than', 'you', 'your', 'i', 'my', 'me', 'us', 'one', 'some', 'many', 'more', 'most', 'also', 'only', 'just', 'still', 'about', 'every', 'each', 'all'])
export const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'the', 'to', 'with', 'how', 'what', 'why', 'vs'])

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []

/** The term a title names, or '' when it names none. */
export function termOfTitle(title: string, unitTitle = ''): string {
  let t = title.replace(/\s+/g, ' ').trim()
  // "Reading title - Author (36 pp): first words of a passage" names the reading
  t = t.replace(/\s*[-–—]\s*[^-–—:]*\(\s*\d+\s*pp?\s*\)\s*:.*$/i, '')
  // "Module 3 Lecture Slides - The Woman Question" names what follows the dash
  const dash = t.match(/^(.{3,60}?)\s+[-–—]\s+(.{3,})$/)
  if (dash && wordsOf(dash[1]).every((w) => GENERIC.has(w) || /^\d+$/.test(w) || /^(?:module|modlue|mod)$/.test(w))) t = dash[2].trim()
  if (WEEKLY_RE.test(t) || /^(?:lecture video|lecture|slides)\b/i.test(t)) t = unitTitle.replace(WEEKLY_RE, '').replace(/^\s*[:\-–—.]\s*/, '').trim()
  else if (t.includes(':')) {
    const head = t.split(':')[0].trim()
    if (wordsOf(head).length >= 2) t = head
  }
  t = t.replace(/[….]+$/u, '').trim()
  return validTerm(t) ? t : ''
}

function validTerm(t: string): boolean {
  if (!t) return false
  const open = (t.match(/\(/g) ?? []).length
  const close = (t.match(/\)/g) ?? []).length
  if (open !== close) return false
  const words = wordsOf(t)
  if (words.length === 0 || words.length > MAX_TERM_WORDS) return false
  const letters = (t.match(/\p{L}/gu) ?? []).length
  if (letters / t.replace(/\s/g, '').length < 0.85) return false
  if (words.every((w) => GENERIC.has(w) || w.length < 4)) return false
  if (words.some((w) => CLAUSE_WORDS.has(w))) return false
  // Text read from a picture can come out as scraps ("CORK Piovey Fhest TE Lo 3"): too many stubs or bare numbers
  const named = words.filter((w) => !STOP_WORDS.has(w))
  if (named.filter((w) => w.length < 3 || /^\d+$/.test(w)).length / named.length > 0.25) return false
  // A fragment, not a name: it starts in the middle of a sentence or ends on a joining word
  if (/^[a-z]/.test(t) && words.length > 3) return false
  if (STOP_WORDS.has(words[words.length - 1]) || LEADING_JOINERS.has(words[0])) return false
  return words.some((w) => w.length >= 5)
}

/** A name never starts with one of these; a title that does is the middle of a sentence. */
const LEADING_JOINERS = new Set(['of', 'in', 'on', 'to', 'for', 'with', 'by', 'from', 'at', 'as', 'and', 'or'])

const keyOfTerm = (term: string): string =>
  wordsOf(term)
    .filter((w) => !STOP_WORDS.has(w))
    .join(' ')

const usable = (e: KnowledgeEntry): boolean => Boolean(e.title && e.summary && e.citations.length > 0)

/** Thin terms of a course, the thinnest first. */
export function thinTerms(index: CourseKnowledgeIndex): ThinTerm[] {
  const byKey = new Map<string, ThinTerm>()
  for (const e of index.entries) {
    if (!usable(e)) continue
    const term = termOfTitle(e.title, e.unitTitle)
    const key = keyOfTerm(term)
    if (!key) continue
    const row = byKey.get(key) ?? { key, term, entries: 0, chars: 0 }
    row.entries += 1
    row.chars += e.summary.length + (e.detail?.length ?? 0)
    byKey.set(key, row)
  }
  return [...byKey.values()].filter((t) => t.entries < THIN_ENTRIES || t.chars < THIN_CHARS).sort((a, b) => a.chars - b.chars || a.key.localeCompare(b.key))
}

/** Drops a plural "s" so "markets" meets "market"; enough for matching a term against a title. */
export const stem = (w: string): string => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') ? w.slice(0, -1) : w)

/** The words of a term that carry its meaning, stemmed. */
export const contentWords = (text: string): string[] => wordsOf(text).filter((w) => !STOP_WORDS.has(w) && w.length > 2).map(stem)
