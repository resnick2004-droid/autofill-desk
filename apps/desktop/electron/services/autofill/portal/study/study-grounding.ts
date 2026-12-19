/**
 * The Study side's part of an assignment's package (PLAN.md S4, the flywheel): what the student
 * wrote down or starred while studying a course travels with that course's assignments.
 *
 * Only what the student made or marked goes in: notes kept for assignments
 * (`pinnedToAutomation`) and starred knowledge entries the assignment's own words call for. What
 * the app distilled by itself stays out: the course's sources are already sent whole
 * (portal/course/course-first-grounding.ts), and a second, shortened copy of them would be noise.
 * A course the student has not studied adds nothing, so its packages are what they were.
 *
 * The notes arrive as the last source of the `<course_materials>` block under a kind of their own
 * (`STUDENT_NOTES_SOURCE_KIND`): the writer reads them, but they are never offered as a source to
 * cite and never count as a reference that was sent (course-span.ts, deliverable-engine.ts).
 *
 * Pure: no `electron` import, no file system.
 */
import { sourceHeadLine, STUDENT_NOTES_SOURCE_KIND } from '../course/course-source'
import type { CourseKnowledgeIndex } from '../course-model/concept-types'

export const STUDY_NOTES_SOURCE_TITLE = "The student's own study notes for this course"
/** The most the notes may add to a package. */
export const STUDY_NOTES_MAX_CHARS = 3_000
export const STUDY_STARRED_MAX = 5
/** How much of an assignment's instructions is compared with the notes (its title goes first). */
export const STUDY_QUERY_MAX_CHARS = 4_000

/** A word shorter than this tells nothing ("of", "in", "the" in any language written with spaces). */
const MIN_WORD_CHARS = 4
/**
 * The words used most in a language are its short ones, so what a note shares with an assignment
 * has to include one word at least this long: "that" and "with" in both prove nothing.
 */
const LONG_WORD_CHARS = 6
/** Writing with no spaces between words: a word there is two or three characters, and the short ones carry the meaning. */
const UNSPACED_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const UNSPACED_MIN_CHARS = 2
/**
 * A word found all over a course tells nothing about one assignment: with this many units, a word
 * in more than two thirds of them. A unit's own subject stays telling however often that unit says
 * it, and a course with fewer units cannot say what is common (the long word below is for that).
 */
const COMMON_MIN_UNITS = 3
const COMMON_UNIT_SHARE = 2 / 3
/** A note goes with an assignment that shares this many of its telling words: two at least, a quarter of them, four at most. */
const SHARED_MIN = 2
const SHARED_SHARE = 0.25
const SHARED_ENOUGH = 4

/** Words as the computer's own language tables cut them (they know where a word ends in writing with no spaces). */
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null

const wordsOf = (text: string): string[] => {
  const plain = (text || '').toLowerCase().normalize('NFKC')
  const cut = segmenter ? Array.from(segmenter.segment(plain), (s) => (s.isWordLike ? s.segment : '')) : plain.split(/[^\p{L}\p{N}]+/u)
  return cut.filter((t) => /\p{L}/u.test(t) && t.length >= (UNSPACED_RE.test(t) ? UNSPACED_MIN_CHARS : MIN_WORD_CHARS))
}

const isLongWord = (w: string): boolean => w.length >= LONG_WORD_CHARS || UNSPACED_RE.test(w)

/** Tags and line breaks a note may not bring into the block it is put in. */
const oneLine = (text: string): string =>
  (text || '')
    .replace(/<\/?course_materials\b[^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export interface StudyNotesSource {
  text: string
  notes: number
  starred: number
}

/**
 * The notes and starred entries to send with one assignment, or null when there are none.
 * A note with no unit is about the whole course and always goes. A note of a unit, and a starred
 * entry, go when they share enough telling words with the assignment (its title and the start of
 * its instructions): two at least and a quarter of their own, one of them a long word, the ones
 * sharing the most first. A telling word has four letters or more and is not found all over the
 * course (in more than two thirds of its units; a course just begun cannot say what is common, which
 * is what the long word is for); the words compared are the note's or the entry's own, since a
 * unit's name ("Unit 2") is in every title of a course.
 */
export function studyNotesFor(index: CourseKnowledgeIndex | null, p: { title: string; instructions?: string; maxChars?: number }): StudyNotesSource | null {
  if (!index) return null
  const maxChars = p.maxChars ?? STUDY_NOTES_MAX_CHARS
  // What is said about the whole course belongs to no unit and is not counted
  const unitOf = (x: { unitId?: string; unitTitle?: string }): string => x.unitId || (x.unitTitle || '').trim().toLowerCase()
  const texts = [...index.entries.map((e) => ({ unit: unitOf(e), text: `${e.title} ${e.summary}` })), ...index.studentNotes.map((n) => ({ unit: unitOf(n), text: `${n.title} ${n.body}` }))].filter((t) => t.unit)
  const units = new Set(texts.map((t) => t.unit))
  const common = new Set<string>()
  if (units.size >= COMMON_MIN_UNITS) {
    const seenIn = new Map<string, Set<string>>()
    for (const t of texts) {
      for (const w of wordsOf(t.text)) {
        const set = seenIn.get(w)
        if (set) set.add(t.unit)
        else seenIn.set(w, new Set([t.unit]))
      }
    }
    for (const [w, where] of seenIn) if (where.size / units.size > COMMON_UNIT_SHARE) common.add(w)
  }
  const asked = new Set(wordsOf(`${p.title} ${(p.instructions || '').slice(0, STUDY_QUERY_MAX_CHARS)}`).filter((w) => !common.has(w)))
  /** How many of its own telling words a text shares with the assignment, when that is enough; else 0. */
  const shared = (text: string): number => {
    const own = new Set(wordsOf(text).filter((w) => !common.has(w)))
    let n = 0
    let long = false
    for (const w of own) {
      if (!asked.has(w)) continue
      n++
      if (isLongWord(w)) long = true
    }
    return long && n >= Math.max(SHARED_MIN, Math.min(SHARED_ENOUGH, Math.ceil(own.size * SHARED_SHARE))) ? n : 0
  }
  const notes = index.studentNotes
    .filter((n) => n.pinnedToAutomation && n.body.trim())
    .map((n) => ({ n, whole: !n.unitId && !n.unitTitle, hit: shared(`${n.title} ${n.body}`) }))
    .filter((x) => x.whole || x.hit > 0)
    .sort((a, b) => Number(b.whole) - Number(a.whole) || b.hit - a.hit || b.n.updatedAt - a.n.updatedAt)
    .map((x) => x.n)
  const starred = index.entries
    .filter((e) => e.starred)
    .map((e, i) => ({ e, i, hit: shared(`${e.title} ${e.summary} ${e.detail || ''}`) }))
    .filter((x) => x.hit > 0)
    .sort((a, b) => b.hit - a.hit || a.i - b.i)
    .slice(0, STUDY_STARRED_MAX)
    .map((x) => x.e)
  const lines: string[] = []
  let used = 0
  let noteCount = 0
  let starCount = 0
  const add = (line: string): boolean => {
    if (used + line.length + 1 > maxChars) return false
    lines.push(line)
    used += line.length + 1
    return true
  }
  // A line that does not fit is left out; a shorter one after it may still go
  for (const n of notes) {
    const unit = oneLine(n.unitTitle || '')
    if (add(`- ${oneLine(n.title)}${unit ? ` (${unit})` : ''}: ${oneLine(n.body)}`)) noteCount++
  }
  for (const e of starred) {
    const c = e.citations[0]
    const from = c ? ` (from ${oneLine(c.sourceTitle)}${c.page ? `, p. ${c.page}` : ''})` : ''
    if (add(`- Marked as important by the student — ${oneLine(e.title)}: ${oneLine(e.summary)}${from}`)) starCount++
  }
  return lines.length > 0 ? { text: lines.join('\n'), notes: noteCount, starred: starCount } : null
}

const CLOSE_RE = /\n?<\/course_materials>\s*$/
const HEAD_RE = /^\[Source (\d+) \|/gm

/**
 * The course material block with the notes as its last source (the head line the prompt builders
 * and the eval's package reader already read). A block that is not a `<course_materials>` block
 * is returned as it was.
 */
export function withStudyNotes(block: string, notes: StudyNotesSource | null): string {
  if (!notes || !CLOSE_RE.test(block)) return block
  let last = 0
  for (const m of block.matchAll(HEAD_RE)) last = Math.max(last, Number(m[1]))
  return block.replace(CLOSE_RE, `\n\n${sourceHeadLine(last + 1, STUDENT_NOTES_SOURCE_KIND, STUDY_NOTES_SOURCE_TITLE)}\n${notes.text}\n</course_materials>`)
}
