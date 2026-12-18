/**
 * Exam Detector & Auto-Rebalancing Timeline (PLAN.md S2).
 *
 * Answers three questions for the Study side: which exams and quizzes are coming, how much each
 * one counts, and what to study on which day — also after a day was missed.
 *
 *  1. Detection. From the checklist: an item the course data hands in as a quiz, one the checklist
 *     keeps for the student alone (proctored or in person), or — the course data saying nothing —
 *     one the app's one exam rule names (`isExamOrQuizWork`, portal/course/hand-in.ts). The same rule
 *     reads the course data of a course the app read that the checklist does not cover (Study
 *     sees every course the app read, not only the last sweep's). From the syllabus: its grading scheme (rows
 *     that end in a share of the grade and add up to the whole) gives each exam its weight; a
 *     heavy row no checklist item answers, written on a line of the syllabus that carries a date,
 *     is an exam the portal does not list. From the student: added by hand.
 *  2. Plan. Study days are counted back from the exam. The last one is a review of everything;
 *     the days before it take the topics in course order, each with a second look two days after
 *     the first. A heavier exam gets more minutes and is planned first, so it keeps the days
 *     nearest to it when two exams want the same ones.
 *  3. Rebalance. Blocks of a day gone by that were not done move onto the days left, nearest
 *     first, inside the day's limit; what cannot fit is left to the final review and the plan
 *     says it is short.
 *
 * Pure and local: no model, no network, no `electron` import. Dates are the computer's own zone,
 * in the checklist's `dueAt` form ("2026-12-19T09:00"); a day is "2026-12-19".
 */
import type { PortalMissionItem } from '@copilot/shared'
import { handInRoute, isExamOrQuizWork } from '../course/hand-in'
import { parseLocalDueAt } from '../mission/upcoming'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Days
// ─────────────────────────────────────────────────────────────────────────────────────────────

const pad = (n: number): string => String(n).padStart(2, '0')

/** The local day of a time, "YYYY-MM-DD". */
export function dayOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** A day moved by whole days (through the calendar, so month ends and clock changes are right). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(y, m - 1, d + n, 12)
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
}

/** Every day from `from` to `to`, both included; empty when `to` is before `from`. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d)
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. Detection
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** `course`: a dated quiz or exam in the course data of a course the app read that the checklist does not cover. */
export type ExamSource = 'checklist' | 'course' | 'syllabus' | 'manual'

export interface StudyExam {
  /** The same on every sweep: made from where it came from, the course and the title. */
  id: string
  course: string
  title: string
  /** Local date and time, "YYYY-MM-DDTHH:MM". */
  at: string
  source: ExamSource
  /** `exam`: sat once, heavy or for the student alone. `quiz`: one of a run of small ones. */
  kind: 'exam' | 'quiz'
  /** Share of the course grade, 0 to 1, when the syllabus's grading scheme gives it. */
  weight?: number
  /** The grading-scheme row the weight came from. */
  weightFrom?: string
  /** The checklist item it was found as (this sweep's id). */
  itemId?: string
  /** One sitting of several found exams (`oneSitting`): their ids, the sitting's own among them. */
  parts?: string[]
}

/** Used when the syllabus gives no weight. */
export const DEFAULT_EXAM_WEIGHT = 0.2
export const DEFAULT_QUIZ_WEIGHT = 0.05
/** A grading-scheme row at or above this share, found only in the syllabus, is an exam of its own. */
export const SYLLABUS_EXAM_MIN_WEIGHT = 0.1

export type ExamChecklistItem = Pick<PortalMissionItem, 'id' | 'title' | 'course' | 'itemType' | 'dueAt' | 'handIn' | 'workLane' | 'bucket' | 'status' | 'courseDataId'>

/** A course or title as the planner compares it (case, accents and separators aside). */
export const slug = (s: string): string =>
  (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)

export const examIdOf = (source: ExamSource, course: string, title: string): string => `${source}:${slug(course)}:${slug(title)}`

/**
 * The exams and quizzes on the checklist that are still ahead: dated, not a note, not done or
 * skipped, and an exam by the course data, by the checklist's own lane, or by the app's exam rule.
 */
export function examsFromChecklist(items: readonly ExamChecklistItem[], nowMs: number, source: 'checklist' | 'course' = 'checklist'): StudyExam[] {
  const out = new Map<string, StudyExam>()
  for (const item of items) {
    if (item.bucket === 'note' || item.status === 'completed' || item.status === 'skipped') continue
    const at = parseLocalDueAt(item.dueAt)
    if (!Number.isFinite(at) || at < nowMs) continue
    const alone = item.workLane === 'student-only'
    // The course data decides when it states the hand-in; only where it says nothing do the
    // words of the title count, and never for work the checklist already knows as a file to make
    const route = handInRoute(item.handIn)
    const worded = route === null && item.workLane !== 'copilot-prep' && isExamOrQuizWork(item)
    if (!alone && route !== 'quiz' && !worded) continue
    const id = examIdOf(source, item.course, item.title)
    if (out.has(id)) continue
    out.set(id, { id, course: item.course, title: item.title, at: (item.dueAt as string).slice(0, 16), source, kind: route === 'quiz' && !alone ? 'quiz' : 'exam', itemId: item.id })
  }
  // Titles of one course that differ only in their numbers ("Quiz 3", "Quiz 4") are a run of small ones
  const runOf = (e: StudyExam): string => `${slug(e.course)}:${slug(e.title.replace(/\d+/g, ' '))}`
  const runs = new Map<string, number>()
  for (const e of out.values()) runs.set(runOf(e), (runs.get(runOf(e)) || 0) + 1)
  return [...out.values()].map((e): StudyExam => ((runs.get(runOf(e)) || 0) > 1 ? { ...e, kind: 'quiz' } : e)).sort(byDate)
}

const byDate = (a: StudyExam, b: StudyExam): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1)

export interface GradeRow {
  label: string
  /** 0 to 1. */
  weight: number
}

const PERCENT_RE = /(\d{1,3}(?:[.,]\d+)?)\s*%/g
const HAS_PERCENT_RE = /\d\s*%/
/** Lines between two rows of one scheme that are not rows themselves (a wrapped label, a blank). */
const SCHEME_GAP_LINES = 2

/**
 * The grading scheme of a syllabus: a run of lines that each carry one share of the grade and
 * together add up to the whole (99–101%). A "total" row after them is left out. Found by the
 * numbers alone, so it holds in any language; [] when the text has no such run.
 */
export function gradingSchemeOf(text: string): GradeRow[] {
  const lines = (text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim())
  const rows: Array<{ line: number; label: string; pct: number; mid: number }> = []
  for (const [i, line] of lines.entries()) {
    const found = [...line.matchAll(PERCENT_RE)]
    if (found.length !== 1) continue
    const pct = Number(found[0][1].replace(',', '.'))
    if (!(pct > 0 && pct <= 100)) continue
    const clean = (s: string): string => s.replace(/[\s.:;,\-–—|()[\]…·•*_]+$/u, '').replace(/^[\s.:;,\-–—|()[\]…·•*_]+/u, '')
    // The label is on the line with the number, or on the line above when the number stands alone
    let label = clean(line.replace(found[0][0], ' '))
    if (!/\p{L}{2}/u.test(label)) label = clean(lines[i - 1] || '')
    if (!/\p{L}{2}/u.test(label) || label.length > 90) continue
    // A number with words on both sides ("Late work: 10% per day") is less likely a row of the scheme
    const letters = (t: string): number => (t.match(/\p{L}/gu) || []).length
    const at = found[0].index ?? 0
    rows.push({ line: i, label, pct, mid: Math.min(letters(line.slice(0, at)), letters(line.slice(at + found[0][0].length))) })
  }
  // Every run that makes the whole; the nearest to 100, then the longest, then the cleanest rows
  let best: { rows: typeof rows; off: number; mid: number } | null = null
  for (let start = 0; start < rows.length; start++) {
    let sum = 0
    for (let end = start; end < rows.length; end++) {
      if (end > start && rows[end].line - rows[end - 1].line > SCHEME_GAP_LINES + 1) break
      sum += rows[end].pct
      if (sum > 101) break
      if (end === start || Math.abs(sum - 100) > 1) continue
      const run = rows.slice(start, end + 1)
      const cand = { rows: run, off: Math.round(Math.abs(sum - 100) * 100), mid: run.reduce((a, r) => a + r.mid, 0) }
      const better = !best || cand.off < best.off || (cand.off === best.off && (run.length > best.rows.length || (run.length === best.rows.length && cand.mid < best.mid)))
      if (better) best = cand
      break
    }
  }
  return best ? best.rows.map((r) => ({ label: r.label, weight: r.pct / 100 })) : []
}

/** The words of a title that can tell two pieces of work apart: letters, three or more. */
function nameTokens(s: string): string[] {
  return (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => /\p{L}/u.test(t) && t.length >= 3)
}

/** Two words are the same when one begins the other over four letters or more ("quiz", "quizzes"). */
const sameWord = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))

/**
 * The grading row a title answers, or null. A row's telling words are those no other row shares
 * ("exam" in "Midterm exam" and "Final exam" tells neither apart). The row carrying the most of
 * them wins, then the one the title covers the larger part of; an even match answers none.
 * `whole` is false when the title and the label each name something the other does not ("Midterm
 * exam" under a "Final exam" row, "Chapter 4 quiz" under "Weekly quizzes"): the row may then be
 * a piece of work of its own, which the syllabus's dates settle (`examsFromSyllabus`).
 */
function rowFor(title: string, scheme: readonly GradeRow[]): { row: GradeRow; whole: boolean } | null {
  const t = nameTokens(title)
  let best: { row: GradeRow; whole: boolean } | null = null
  let bestKey = 0
  let even = false
  for (const row of scheme) {
    const label = nameTokens(row.label)
    const others = scheme.filter((r) => r !== row).flatMap((r) => nameTokens(r.label))
    const telling = label.filter((w) => !others.some((x) => sameWord(w, x)))
    const score = telling.filter((w) => t.some((x) => sameWord(w, x))).length
    if (score === 0) continue
    const key = score + score / (2 * label.length)
    if (key > bestKey) {
      best = { row, whole: score === telling.length || t.every((x) => label.some((w) => sameWord(w, x))) }
      bestKey = key
      even = false
    } else if (key === bestKey) even = true
  }
  return even ? null : best
}

/**
 * Each exam with its share of the grade, from the grading row its title answers (`rowFor`). A row
 * several exams answer ("Quizzes 20%") is shared out among them, and among every piece of work of
 * the course that answers it when the course data lists them (`activities`: the titles of its dated
 * work, done or not): two weekly quizzes left of fourteen are not half the "Weekly quizzes" row
 * each. An exam no row names keeps no weight (a default is used when planning).
 */
export function withSyllabusWeights(exams: readonly StudyExam[], scheme: readonly GradeRow[], activities: readonly string[] = []): StudyExam[] {
  const rowOf = new Map<string, GradeRow>()
  const count = new Map<GradeRow, number>()
  for (const e of exams) {
    const row = rowFor(e.title, scheme)?.row
    if (!row) continue
    rowOf.set(e.id, row)
    count.set(row, (count.get(row) || 0) + 1)
  }
  const inCourse = new Map<GradeRow, number>()
  for (const title of activities) {
    const row = rowFor(title, scheme)?.row
    if (row && count.has(row)) inCourse.set(row, (inCourse.get(row) || 0) + 1)
  }
  for (const [row, n] of inCourse) count.set(row, Math.max(count.get(row) || 0, n))
  return exams.map((e) => {
    const row = rowOf.get(e.id)
    if (!row) return e
    const shared = count.get(row) || 1
    const weight = Math.round((row.weight / shared) * 1000) / 1000
    // A row of its own says which it is; one of several under a row stays what the checklist found
    return { ...e, weight, weightFrom: row.label, kind: shared > 1 ? e.kind : weight >= SYLLABUS_EXAM_MIN_WEIGHT ? 'exam' : 'quiz' }
  })
}

/** Month names of the given languages (long and short), from the computer's own tables. */
function monthTable(locales: readonly string[]): Map<string, number> {
  const table = new Map<string, number>()
  for (const locale of locales) {
    for (const width of ['long', 'short'] as const) {
      let fmt: Intl.DateTimeFormat
      try {
        fmt = new Intl.DateTimeFormat(locale, { month: width, timeZone: 'UTC' })
      } catch {
        continue
      }
      for (let m = 0; m < 12; m++) {
        const name = fmt.format(new Date(Date.UTC(2024, m, 15))).toLowerCase().replace(/\.$/, '')
        if (/^\p{L}{3,}$/u.test(name) && !table.has(name)) table.set(name, m)
      }
    }
  }
  return table
}

/** Whether the language writes the day before the month in a date of numbers alone. */
function dayFirst(locale: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(locale).formatToParts(new Date(2024, 0, 2))
    return parts.findIndex((p) => p.type === 'day') < parts.findIndex((p) => p.type === 'month')
  } catch {
    return false
  }
}

/**
 * The dates written on one line, as days: "2026-12-19", "12/19" or "19.12." (the order of the
 * computer's language), "December 19" and "19 December" in the given languages. A date with no
 * year is the next time that day comes (a day up to a month back is still this year's).
 */
export function datesOnLine(line: string, nowMs: number, locales: readonly string[] = [systemLocale(), 'en-US']): string[] {
  const out: string[] = []
  const now = new Date(nowMs)
  const put = (y: number | null, m: number, d: number): void => {
    if (m < 0 || m > 11 || d < 1 || d > 31) return
    let year = y
    if (year === null) {
      year = now.getFullYear()
      if (new Date(year, m, d, 23, 59).getTime() < nowMs - 30 * 86_400_000) year++
    } else if (year < 100) year += 2000
    const t = new Date(year, m, d, 12)
    if (t.getMonth() !== m) return
    const day = dayOf(t.getTime())
    if (!out.includes(day)) out.push(day)
  }
  let rest = line
  for (const m of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    put(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    rest = rest.replace(m[0], ' ')
  }
  const first = dayFirst(locales[0])
  // "19.12." and "19.12.2026": day first wherever dots are used; a lone "2.5" is a number
  for (const m of rest.matchAll(/(?<![\d.,/])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?(?!\d)/g)) put(m[3] ? Number(m[3]) : null, Number(m[2]) - 1, Number(m[1]))
  // "12/19" and "12/19/2026": the order of the computer's language unless a number over 12 settles it
  for (const m of rest.matchAll(/(?<![\d.,/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d%/])/g)) {
    const a = Number(m[1])
    const b = Number(m[2])
    if (!m[3] && (a > 31 || b > 31 || (a > 12 && b > 12))) continue
    const useDayFirst = a > 12 ? true : b > 12 ? false : first
    put(m[3] ? Number(m[3]) : null, (useDayFirst ? b : a) - 1, useDayFirst ? a : b)
  }
  const months = monthTable(locales)
  const words = rest.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  for (const [i, w] of words.entries()) {
    const month = months.get(w)
    if (month === undefined) continue
    const num = (s: string | undefined): number | null => (s && /^\d{1,2}(?:st|nd|rd|th)?$/.test(s) ? parseInt(s, 10) : null)
    const year = (s: string | undefined): number | null => (s && /^\d{4}$/.test(s) ? Number(s) : null)
    const after = num(words[i + 1])
    const before = num(words[i - 1]) ?? (words[i - 1] && words[i - 1].length <= 2 ? num(words[i - 2]) : null)
    if (after !== null) put(year(words[i + 2]), month, after)
    else if (before !== null) put(year(words[i + 1]), month, before)
  }
  return out
}

function systemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en-US'
  } catch {
    return 'en-US'
  }
}

const answersWhole = (e: StudyExam, row: GradeRow, scheme: readonly GradeRow[]): boolean => {
  const m = rowFor(e.title, scheme)
  return m?.row === row && m.whole
}

/**
 * Exams the syllabus lists and the checklist does not: a grading row of `SYLLABUS_EXAM_MIN_WEIGHT`
 * or more that no known exam answers whole, on a line of the syllabus (other than its own grading
 * row) that carries every word of its label and one date still ahead, a day no known exam of that
 * row is on.
 */
export function examsFromSyllabus(p: { course: string; text: string; known: readonly StudyExam[]; nowMs: number; locales?: readonly string[] }): StudyExam[] {
  const scheme = gradingSchemeOf(p.text)
  const out: StudyExam[] = []
  const today = dayOf(p.nowMs)
  const lines = (p.text || '').split(/\r?\n/)
  for (const row of scheme) {
    if (row.weight < SYLLABUS_EXAM_MIN_WEIGHT) continue
    if (p.known.some((e) => answersWhole(e, row, scheme))) continue
    const words = nameTokens(row.label)
    if (words.length === 0) continue
    for (const line of lines) {
      if (HAS_PERCENT_RE.test(line)) continue
      const has = nameTokens(line)
      if (!words.every((w) => has.some((x) => sameWord(w, x)))) continue
      const days = datesOnLine(line, p.nowMs, p.locales).filter((d) => d >= today)
      if (days.length !== 1) continue
      // A known exam on that day, weighed by this row or by none, is this one under another name
      if (p.known.some((e) => e.at.slice(0, 10) === days[0] && (e.weightFrom === row.label || (e.kind === 'exam' && e.weight === undefined)))) break
      out.push({ id: examIdOf('syllabus', p.course, row.label), course: p.course, title: row.label, at: `${days[0]}T09:00`, source: 'syllabus', kind: 'exam', weight: row.weight, weightFrom: row.label })
      break
    }
  }
  return out.sort(byDate)
}

/**
 * Everything known about what is coming: the checklist's exams, the course data's (for courses the
 * checklist does not cover), the syllabus's own, and the student's, each with its weight where a
 * syllabus gives one. `dismissed` exams are left out; an exam the student added replaces a found
 * one of the same course and title.
 */
export function detectExams(p: {
  items: readonly ExamChecklistItem[]
  /** What the course data lists for the courses the app read that the checklist does not cover. */
  courseItems?: readonly ExamChecklistItem[]
  /** The titles of every dated piece of work in a course's data, done or not, by course name. */
  activities?: Readonly<Record<string, readonly string[]>>
  /** Syllabus text by course name. */
  syllabi?: Readonly<Record<string, string>>
  manual?: readonly StudyExam[]
  dismissed?: readonly string[]
  nowMs: number
  locales?: readonly string[]
}): StudyExam[] {
  const sameCourse = (a: string, b: string): boolean => slug(a) === slug(b)
  const manual = (p.manual || []).filter((e) => parseLocalDueAt(e.at) >= p.nowMs)
  const taken = new Set(manual.map((e) => `${slug(e.course)}:${slug(e.title)}`))
  let found = [...examsFromChecklist(p.items, p.nowMs), ...examsFromChecklist(p.courseItems || [], p.nowMs, 'course')].filter((e) => !taken.has(`${slug(e.course)}:${slug(e.title)}`))
  const all: StudyExam[] = []
  const courses = new Map<string, string>()
  for (const c of [...found.map((e) => e.course), ...Object.keys(p.syllabi || {})]) if (!courses.has(slug(c))) courses.set(slug(c), c)
  for (const course of courses.values()) {
    const text = Object.entries(p.syllabi || {}).find(([c]) => sameCourse(c, course))?.[1] || ''
    const mine = found.filter((e) => sameCourse(e.course, course))
    found = found.filter((e) => !sameCourse(e.course, course))
    const scheme = gradingSchemeOf(text)
    const weighted = withSyllabusWeights(mine, scheme, Object.entries(p.activities || {}).find(([c]) => sameCourse(c, course))?.[1])
    const own = manual.filter((e) => sameCourse(e.course, course))
    const listed = examsFromSyllabus({ course, text, known: [...weighted, ...own], nowMs: p.nowMs, locales: p.locales })
    // A row that turned out to be an exam of its own gives its weight to no other
    const rows = new Set(listed.map((e) => e.weightFrom))
    all.push(...weighted.map((e, i) => (rows.has(e.weightFrom) ? mine[i] : e)), ...listed.filter((e) => !taken.has(`${slug(e.course)}:${slug(e.title)}`)))
  }
  all.push(...found)
  const gone = new Set(p.dismissed || [])
  // Said of each found exam before they are joined: a part the student set aside stays aside
  return [...oneSitting(all.filter((e) => !gone.has(e.id))), ...manual.filter((e) => !gone.has(e.id))].sort(byDate)
}

/**
 * Found exams of one course at the same time are one sitting (two quizzes a course closes at the
 * same minute): one exam, studied for once, not two plans over the same topics on the same days.
 * Its parts are named in the course's order ("Week 9" before "Week 10"); its weight adds the
 * weights its parts have. Its id is the smallest of its parts' ids, whatever order they came in,
 * and `parts` keeps them all: a "not an exam" on the sitting is said of each part.
 */
function oneSitting(exams: readonly StudyExam[]): StudyExam[] {
  const groups = new Map<string, StudyExam[]>()
  for (const e of exams) {
    const key = `${slug(e.course)}|${e.at}`
    groups.set(key, [...(groups.get(key) || []), e])
  }
  return [...groups.values()].map((group): StudyExam => {
    if (group.length === 1) return group[0]
    const parts = [...group].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }) || (a.id < b.id ? -1 : 1))
    const ids = parts.map((e) => e.id).sort()
    const lead = parts.find((e) => e.id === ids[0])!
    const weighed = parts.filter((e) => e.weight !== undefined)
    const weight = weighed.length > 0 ? Math.round(weighed.reduce((sum, e) => sum + (e.weight as number), 0) * 1000) / 1000 : undefined
    const rows = new Set(weighed.map((e) => e.weightFrom))
    const { weight: _w, weightFrom: _f, ...rest } = lead
    return {
      ...rest,
      title: parts.map((e) => e.title).join(' + '),
      kind: parts.some((e) => e.kind === 'exam') ? 'exam' : 'quiz',
      parts: ids,
      ...(weight !== undefined ? { weight } : {}),
      ...(weight !== undefined && rows.size === 1 && weighed[0].weightFrom ? { weightFrom: weighed[0].weightFrom } : {})
    }
  })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. The plan
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface StudyTopic {
  id: string
  title: string
  /** How large it is beside the others (1 when not given). */
  size?: number
}

export type StudyBlockKind = 'learn' | 'review' | 'final-review'

export interface StudyBlock {
  id: string
  day: string
  kind: StudyBlockKind
  minutes: number
  topicIds: string[]
  done?: boolean
  /** The day it was first planned for, when a missed day moved it. */
  movedFrom?: string
}

export interface StudyPlan {
  examId: string
  course: string
  title: string
  examAt: string
  /** The weight the plan was made with (the syllabus's, or the default for its kind). */
  weight: number
  dailyMinutes: number
  maxDailyMinutes: number
  topics: StudyTopic[]
  blocks: StudyBlock[]
  /** The days left do not hold everything: some second looks or minutes were given up. */
  short: boolean
  createdAt: number
  rebalancedAt?: number
}

export interface PlanOptions {
  nowMs: number
  /** Minutes a day the student means to study (all exams together). */
  dailyMinutes?: number
  /** The most a day may hold when days are short. */
  maxDailyMinutes?: number
  /** Minutes for a topic of size 1 in an exam of ordinary weight. */
  minutesPerTopic?: number
  /** Minutes already planned on a day by other exams. */
  taken?: Readonly<Record<string, number>>
}

export const DEFAULT_DAILY_MINUTES = 60
export const DEFAULT_MAX_DAILY_MINUTES = 180
export const DEFAULT_MINUTES_PER_TOPIC = 30
/** A second look two days after the first, this share of the first. */
export const REVIEW_SHARE = 0.3
export const REVIEW_AFTER_DAYS = 2
/** Nothing shorter than this is planned on a day. */
export const MIN_BLOCK_MINUTES = 10

const round5 = (n: number): number => Math.max(0, Math.round(n / 5) * 5)

export const weightOf = (exam: Pick<StudyExam, 'weight' | 'kind'>): number => exam.weight ?? (exam.kind === 'exam' ? DEFAULT_EXAM_WEIGHT : DEFAULT_QUIZ_WEIGHT)

/** More of the grade, more minutes: 0.7× for a small quiz, 1× at 20%, up to 1.8× for half the grade. */
export const weightFactor = (weight: number): number => Math.min(1.8, Math.max(0.6, 0.6 + 2 * weight))

/** The last day to study for an exam: the day before it, or the day itself when that is today. */
function lastStudyDay(examAt: string, nowMs: number): string | null {
  const at = parseLocalDueAt(examAt)
  if (!Number.isFinite(at) || at <= nowMs) return null
  const today = dayOf(nowMs)
  const examDay = examAt.slice(0, 10)
  return examDay > today ? addDays(examDay, -1) : today
}

/**
 * The plan for one exam, counted back from it. null when the exam is not ahead. With no topics the
 * exam itself is the one topic (there is still a day-by-day plan to keep).
 */
export function planExam(exam: StudyExam, topics: readonly StudyTopic[], o: PlanOptions): StudyPlan | null {
  const last = lastStudyDay(exam.at, o.nowMs)
  if (!last) return null
  const today = dayOf(o.nowMs)
  const daily = Math.max(MIN_BLOCK_MINUTES, o.dailyMinutes ?? DEFAULT_DAILY_MINUTES)
  const maxDaily = Math.max(daily, o.maxDailyMinutes ?? DEFAULT_MAX_DAILY_MINUTES)
  const weight = weightOf(exam)
  const list: StudyTopic[] = topics.length ? topics.map((t) => ({ ...t })) : [{ id: '*', title: exam.title, size: 3 }]
  const perTopic = (o.minutesPerTopic ?? DEFAULT_MINUTES_PER_TOPIC) * weightFactor(weight)
  let learn = list.map((t) => Math.max(MIN_BLOCK_MINUTES, round5(perTopic * (t.size ?? 1))))
  const learnTotal = learn.reduce((a, b) => a + b, 0)
  const finalMinutes = Math.min(daily, Math.max(20, round5(learnTotal * 0.25)))
  const wanted = learnTotal + round5(learnTotal * REVIEW_SHARE) + finalMinutes
  const taken = o.taken || {}
  const free = (day: string, cap: number): number => {
    const left = cap - (taken[day] || 0)
    return left >= MIN_BLOCK_MINUTES ? left : 0
  }

  // As late as it fits: back from the last study day until the days hold what is wanted
  let days: string[] = []
  let cap = daily
  for (const limit of [daily, maxDaily]) {
    cap = limit
    days = []
    let room = 0
    for (let d = last; d >= today; d = addDays(d, -1)) {
      days.unshift(d)
      room += free(d, limit)
      if (room >= wanted) break
    }
    if (room >= wanted) break
  }
  const room: Record<string, number> = {}
  for (const d of days) room[d] = free(d, cap)
  const blocks: StudyBlock[] = []
  let seq = 0
  const put = (day: string, kind: StudyBlockKind, minutes: number, topicIds: string[]): void => {
    const same = blocks.find((b) => b.day === day && b.kind === kind)
    if (same) {
      same.minutes += minutes
      for (const id of topicIds) if (!same.topicIds.includes(id)) same.topicIds.push(id)
    } else blocks.push({ id: `${exam.id}#${++seq}`, day, kind, minutes, topicIds: [...topicIds] })
    room[day] -= minutes
  }

  // The last day ends with a look over everything (it is kept even on a day another exam filled)
  const finalHere = Math.max(MIN_BLOCK_MINUTES, Math.min(finalMinutes, Math.max(room[last], MIN_BLOCK_MINUTES)))
  put(last, 'final-review', finalHere, list.map((t) => t.id))
  room[last] = Math.max(0, room[last])

  // Too little room for every first look: each topic gets its share of what there is
  const learnRoom = days.reduce((a, d) => a + room[d], 0)
  let short = false
  if (learnRoom < learnTotal) {
    short = true
    const ratio = learnRoom / learnTotal
    learn = learn.map((m) => Math.floor((m * ratio) / 5) * 5)
  }
  const learnedOn = new Map<string, string>()
  let di = 0
  for (const [i, topic] of list.entries()) {
    let left = learn[i]
    while (left >= 5 && di < days.length) {
      const day = days[di]
      const take = Math.min(left, room[day])
      if (take < 5 || (take < MIN_BLOCK_MINUTES && take < left)) {
        di++
        continue
      }
      put(day, 'learn', take, [topic.id])
      learnedOn.set(topic.id, day)
      left -= take
    }
    if (left >= 5) short = true
  }
  // A second look two days on, where a day has room for it; a topic first seen too near the exam
  // has its second look in the final review
  for (const [i, topic] of list.entries()) {
    const first = learnedOn.get(topic.id)
    const minutes = Math.max(MIN_BLOCK_MINUTES, round5(learn[i] * REVIEW_SHARE))
    const day = first ? days.find((d) => d >= addDays(first, REVIEW_AFTER_DAYS) && room[d] >= minutes) : undefined
    if (day) put(day, 'review', minutes, [topic.id])
  }
  blocks.sort(byDay)
  return { examId: exam.id, course: exam.course, title: exam.title, examAt: exam.at, weight, dailyMinutes: daily, maxDailyMinutes: maxDaily, topics: list, blocks, short, createdAt: o.nowMs }
}

const KIND_ORDER: Record<StudyBlockKind, number> = { learn: 0, review: 1, 'final-review': 2 }
const byDay = (a: StudyBlock, b: StudyBlock): number => (a.day < b.day ? -1 : a.day > b.day ? 1 : KIND_ORDER[a.kind] - KIND_ORDER[b.kind])

/** Minutes planned on each day by the blocks still to do. */
export function minutesByDay(plans: readonly StudyPlan[], except?: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of plans) {
    if (p.examId === except) continue
    for (const b of p.blocks) if (!b.done) out[b.day] = (out[b.day] || 0) + b.minutes
  }
  return out
}

/**
 * Plans for several exams sharing the student's days. The heaviest is planned first (then the
 * soonest), so it keeps its minutes and the days nearest to it; a lighter one takes what is left
 * and starts earlier. Returned soonest first.
 */
export function planExams(exams: readonly StudyExam[], topicsOf: (exam: StudyExam) => readonly StudyTopic[], o: PlanOptions): StudyPlan[] {
  const order = [...exams].sort((a, b) => weightOf(b) - weightOf(a) || byDate(a, b))
  const plans: StudyPlan[] = []
  const taken: Record<string, number> = { ...(o.taken || {}) }
  for (const exam of order) {
    const plan = planExam(exam, topicsOf(exam), { ...o, taken })
    if (!plan) continue
    plans.push(plan)
    for (const b of plan.blocks) taken[b.day] = (taken[b.day] || 0) + b.minutes
  }
  return plans.sort((a, b) => (a.examAt < b.examAt ? -1 : a.examAt > b.examAt ? 1 : 0))
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. Rebalance
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The plan with one block marked done or not done. */
export function markBlock(plan: StudyPlan, blockId: string, done: boolean): StudyPlan {
  return { ...plan, blocks: plan.blocks.map((b) => (b.id === blockId ? { ...b, done } : b)) }
}

/** Blocks of a day gone by that were not done. */
export const missedBlocks = (plan: StudyPlan, nowMs: number): StudyBlock[] => plan.blocks.filter((b) => !b.done && b.day < dayOf(nowMs))

/**
 * The plan after missed days: every block of a day gone by that was not done is moved onto the
 * days left before the exam, the nearest day first, up to the day's ordinary minutes and then up
 * to its most. What still does not fit is left to the final review and the plan is marked short.
 * Done blocks stay where they were. The same plan is returned when nothing was missed.
 */
export function rebalancePlan(plan: StudyPlan, nowMs: number, o: { taken?: Readonly<Record<string, number>> } = {}): StudyPlan {
  const missed = missedBlocks(plan, nowMs).sort(byDay)
  if (missed.length === 0) return plan
  const today = dayOf(nowMs)
  const last = lastStudyDay(plan.examAt, nowMs)
  const kept = plan.blocks.filter((b) => b.done || b.day >= today).map((b) => ({ ...b }))
  if (!last) return { ...plan, blocks: kept, short: true, rebalancedAt: nowMs }
  const days = daysBetween(today, last)
  const used: Record<string, number> = { ...(o.taken || {}) }
  for (const b of kept) if (!b.done) used[b.day] = (used[b.day] || 0) + b.minutes
  let seq = Math.max(plan.blocks.length, ...plan.blocks.map((b) => Number(b.id.slice(b.id.lastIndexOf('#') + 1)) || 0))
  let short = plan.short
  const moved: StudyBlock[] = []
  for (const block of missed) {
    let left = block.minutes
    for (const cap of [plan.dailyMinutes, plan.maxDailyMinutes]) {
      for (const day of days) {
        if (left < 5) break
        const room = cap - (used[day] || 0)
        const take = Math.min(left, Math.floor(room / 5) * 5)
        if (take < MIN_BLOCK_MINUTES && take < left) continue
        if (take < 5) continue
        const same = moved.find((b) => b.day === day && b.kind === block.kind && b.movedFrom === block.day)
        if (same) {
          same.minutes += take
          for (const id of block.topicIds) if (!same.topicIds.includes(id)) same.topicIds.push(id)
        } else moved.push({ id: `${plan.examId}#${++seq}`, day, kind: block.kind === 'final-review' ? 'review' : block.kind, minutes: take, topicIds: [...block.topicIds], movedFrom: block.day })
        used[day] = (used[day] || 0) + take
        left -= take
      }
    }
    if (left >= 5) short = true
  }
  return { ...plan, blocks: [...kept, ...moved].sort(byDay), short, rebalancedAt: nowMs }
}

/** Minutes done and minutes in all. */
export function planProgress(plan: StudyPlan): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const b of plan.blocks) {
    total += b.minutes
    if (b.done) done += b.minutes
  }
  return { done, total }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The timeline kept between sweeps
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface StudyTimeline {
  version: 1
  dailyMinutes: number
  /** Exams the student added. */
  manual: StudyExam[]
  /** Found exams the student said are not exams (by id). */
  dismissed: string[]
  exams: StudyExam[]
  plans: StudyPlan[]
  updatedAt: number
}

export const emptyTimeline = (nowMs: number): StudyTimeline => ({ version: 1, dailyMinutes: DEFAULT_DAILY_MINUTES, manual: [], dismissed: [], exams: [], plans: [], updatedAt: nowMs })

/**
 * The timeline brought up to date: exams detected again, a plan made for each new one, plans of
 * exams gone by dropped, and every kept plan rebalanced for missed days. A plan is made again when
 * its exam's date moved, or when nothing in it is done yet and its topics or weight changed; any
 * other plan keeps its blocks and done marks.
 */
export function syncTimeline(
  timeline: StudyTimeline,
  p: { items: readonly ExamChecklistItem[]; courseItems?: readonly ExamChecklistItem[]; activities?: Readonly<Record<string, readonly string[]>>; syllabi?: Readonly<Record<string, string>>; topicsOf: (exam: StudyExam) => readonly StudyTopic[]; nowMs: number; locales?: readonly string[] }
): StudyTimeline {
  const manual = timeline.manual.filter((e) => parseLocalDueAt(e.at) >= p.nowMs)
  const exams = detectExams({ items: p.items, courseItems: p.courseItems, activities: p.activities, syllabi: p.syllabi, manual, dismissed: timeline.dismissed, nowMs: p.nowMs, locales: p.locales })
  // An exam a sweep no longer lists (the portal was not read, or it left the list) keeps its plan
  // while it is still ahead
  const listed = new Set(exams.map((e) => e.id))
  const gone = new Set(timeline.dismissed)
  // while it is still ahead (and is not now part of a listed sitting)
  for (const e of timeline.exams) if (!listed.has(e.id) && !gone.has(e.id) && e.source !== 'manual' && parseLocalDueAt(e.at) >= p.nowMs && !exams.some((x) => x.parts?.includes(e.id))) exams.push(e)
  exams.sort(byDate)
  const kept: StudyPlan[] = []
  const fresh: StudyExam[] = []
  for (const exam of exams) {
    const plan = timeline.plans.find((x) => x.examId === exam.id)
    // A plan nothing was done in yet follows what was learned since (the course's topics, the weight)
    const topicIds = p.topicsOf(exam).map((t) => t.id).join('|') || '*'
    const stale = !!plan && !plan.blocks.some((b) => b.done) && (plan.weight !== weightOf(exam) || plan.topics.map((t) => t.id).join('|') !== topicIds)
    if (plan && plan.examAt === exam.at && !stale) kept.push(plan)
    else fresh.push(exam)
  }
  // One after another, each seeing the days the ones before it already filled
  const plans: StudyPlan[] = []
  for (const [i, plan] of kept.entries()) plans.push(rebalancePlan(plan, p.nowMs, { taken: minutesByDay([...plans, ...kept.slice(i + 1)]) }))
  plans.push(...planExams(fresh, p.topicsOf, { nowMs: p.nowMs, dailyMinutes: timeline.dailyMinutes, taken: minutesByDay(plans) }))
  plans.sort((a, b) => (a.examAt < b.examAt ? -1 : a.examAt > b.examAt ? 1 : 0))
  return { ...timeline, manual, exams, plans, updatedAt: p.nowMs }
}

/** An exam the student adds by hand. null when the date is not ahead or the title is empty. */
export function manualExam(p: { course: string; title: string; at: string; weight?: number; kind?: 'exam' | 'quiz' }, nowMs: number): StudyExam | null {
  const title = (p.title || '').trim()
  const at = parseLocalDueAt(p.at)
  if (!title || !Number.isFinite(at) || at < nowMs) return null
  const weight = typeof p.weight === 'number' && p.weight > 0 && p.weight <= 1 ? p.weight : undefined
  return { id: examIdOf('manual', p.course, title), course: (p.course || '').trim(), title, at: p.at.slice(0, 16), source: 'manual', kind: p.kind ?? 'exam', ...(weight !== undefined ? { weight } : {}) }
}

/** What the student sees on one day across every exam, soonest exam first. */
export function agendaFor(timeline: StudyTimeline, day: string): Array<{ plan: StudyPlan; block: StudyBlock }> {
  const out: Array<{ plan: StudyPlan; block: StudyBlock }> = []
  for (const plan of timeline.plans) for (const block of plan.blocks) if (block.day === day) out.push({ plan, block })
  return out
}
