/**
 * One schedule for Home, Courses and Calendar (UI v2): the to-do list's tasks, Study's exams and
 * quizzes, and Study's planned study blocks, read into one typed, sorted list.
 *
 * Read-only and pure: it takes what the app already holds (the mission plan and the Study
 * overview) and changes nothing. Screens never merge these sources themselves, so a quiz cannot
 * show on Home and be missing from the Calendar.
 *
 * Joins:
 *  - A Study exam found on the checklist (`source: 'checklist'`) is the same thing as a task: the
 *    task's row takes the exam's kind (exam / quiz) and the exam rides along, nothing is listed
 *    twice. Joined on the exam's `itemId`, titles only as a fallback; one sitting of several
 *    (`"Quiz 3 + Quiz 4"`) joins each of its tasks.
 *  - A task Study did not join keeps the kind of work its own data gives (today-model.ts
 *    `workKindOf`: a course-data quiz is a quiz, a proctored or in-person one an exam), so Home's
 *    type chip and the Calendar / Courses pill name the same thing.
 *  - Exams from the course data, the syllabus or added by hand have no task: they are entries of their own.
 *  - Every planned study block of every exam is an entry on its day (no time of day).
 *  - Announcements (`bucket: 'note'`) have no deadline and stay out.
 */
import type { PortalMissionItem, StudyBlockView, StudyExamView, StudyOverview } from '@copilot/shared'
import { parseDueTsClient } from './constants'
import { courseAccentColor, toLocalDateKey } from './calendar-model'
import { isItemDone, workKindOf } from './today-model'

export type ScheduleKind = 'exam' | 'quiz' | 'assignment' | 'study'
/** `past`: done, on an earlier day. */
export type ScheduleUrgency = 'overdue' | 'today' | 'week' | 'later' | 'past' | 'nodate'
export type SchedulePillTone = 'overdue' | 'due' | 'study' | 'done' | 'neutral'

export interface ScheduleEntry {
  /** Unique across the list and stable across renders: `task:<id>`, `exam:<id>`, `study:<examId>:<blockId>`. */
  key: string
  kind: ScheduleKind
  title: string
  course: string
  /** The course as entries are grouped by (case, accents and separators aside). */
  courseKey: string
  courseColor: string
  /** When it is due or held, ms; NaN when there is no date. A study block is set at the end of its day. */
  at: number
  /** Local "YYYY-MM-DD", null when there is no date. */
  day: string | null
  /** False for a study block or a date with no time of day. */
  timed: boolean
  done: boolean
  /** Where it stands against now; a done entry is never overdue. */
  urgency: ScheduleUrgency
  /** Study block: its length and what it covers. */
  minutes?: number
  topics?: string[]
  /** The task behind it (assignments, and exams / quizzes found on the checklist). */
  task?: PortalMissionItem
  /** The Study exam it is, or the exam a study block prepares for. */
  exam?: StudyExamView
  block?: StudyBlockView
}

export interface ScheduleCourse {
  key: string
  name: string
  color: string
  entries: ScheduleEntry[]
  open: number
  overdue: number
  dueToday: number
  /** The soonest open dated entry that is not a study block. */
  next: ScheduleEntry | null
  /** The soonest exam or quiz still ahead. */
  nextExam: ScheduleEntry | null
}

export interface UnifiedSchedule {
  /** Local "YYYY-MM-DD" of `now`. */
  today: string
  /** Dated first by time, then the undated; on one time exams, quizzes, assignments, study. */
  entries: ScheduleEntry[]
  byDay: Map<string, ScheduleEntry[]>
  undated: ScheduleEntry[]
  /** Every course known to the checklist or Study, by name. */
  courses: ScheduleCourse[]
  counts: {
    open: number
    overdue: number
    dueToday: number
    studyBlocksToday: number
    studyMinutesToday: number
  }
}

const DAY = 86_400_000
const KIND_ORDER: Record<ScheduleKind, number> = { exam: 0, quiz: 1, assignment: 2, study: 3 }

/** As study-planner.ts `slug` compares courses and titles. */
export const scheduleKeyOf = (s: string): string =>
  (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)

/** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" as local time; a bare day ends at 23:59. */
function localStamp(s: string): { at: number; timed: boolean } {
  const m = (s || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/)
  if (!m) return { at: NaN, timed: false }
  const timed = m[4] !== undefined
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), timed ? Number(m[4]) : 23, timed ? Number(m[5]) : 59).getTime()
  return { at, timed }
}

function urgencyOf(at: number, done: boolean, now: Date): ScheduleUrgency {
  if (!Number.isFinite(at)) return 'nodate'
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (at < now.getTime()) return !done ? 'overdue' : at >= today ? 'today' : 'past'
  if (at < today + DAY) return 'today'
  if (at < today + 7 * DAY) return 'week'
  return 'later'
}

/** The pill a row shows, the same on every screen (colours in design/tokens.css). */
export function schedulePill(e: ScheduleEntry): { label: string; tone: SchedulePillTone } | null {
  if (e.done) return e.kind === 'study' ? { label: 'Studied', tone: 'done' } : null
  if (e.urgency === 'overdue') return { label: 'Overdue', tone: 'overdue' }
  if (e.kind === 'exam') return { label: e.urgency === 'today' ? 'Exam today' : 'Exam', tone: 'due' }
  if (e.kind === 'quiz') return { label: e.urgency === 'today' ? 'Quiz today' : 'Quiz', tone: 'due' }
  if (e.kind === 'study') return { label: e.minutes ? `Study · ${e.minutes} min` : 'Study', tone: 'study' }
  if (e.urgency === 'today') return { label: 'Due today', tone: 'due' }
  return null
}

/** A Calendar day cell's pill tone: the entry's own pill (schedulePill), Done once finished, else plain. */
export function scheduleCellTone(e: ScheduleEntry): SchedulePillTone {
  if (e.done) return 'done'
  return schedulePill(e)?.tone ?? 'neutral'
}

function byTime(a: ScheduleEntry, b: ScheduleEntry): number {
  const fa = Number.isFinite(a.at)
  const fb = Number.isFinite(b.at)
  if (fa !== fb) return fa ? -1 : 1
  if (fa && a.at !== b.at) return a.at - b.at
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.title.localeCompare(b.title) || (a.key < b.key ? -1 : 1)
}

/**
 * The checklist tasks a checklist exam was found as: its `itemId` first (the task Study read it
 * from); then, for a task the id does not name (the other parts of one sitting, a Study overview
 * older than the id), the same course and title, or one part's title at the same minute.
 */
function tasksOfExam(exam: StudyExamView, tasks: readonly PortalMissionItem[]): PortalMissionItem[] {
  if (exam.source !== 'checklist') return []
  const course = scheduleKeyOf(exam.course)
  const title = scheduleKeyOf(exam.title)
  const parts = new Set(exam.title.split(' + ').map(scheduleKeyOf))
  return tasks.filter((t) => {
    if (exam.itemId && t.id === exam.itemId) return true
    if (scheduleKeyOf(t.course) !== course) return false
    const own = scheduleKeyOf(t.title)
    if (own === title) return true
    return parts.size > 1 && parts.has(own) && (t.dueAt || '').slice(0, 16) === exam.at.slice(0, 16)
  })
}

export function buildUnifiedSchedule(
  items: readonly PortalMissionItem[],
  study: StudyOverview | null,
  now: Date = new Date()
): UnifiedSchedule {
  const tasks = items.filter((i) => i.bucket !== 'note')
  const exams = study?.exams ?? []

  const examOfTask = new Map<string, StudyExamView>()
  const joinedExams = new Set<string>()
  for (const exam of exams) {
    for (const t of tasksOfExam(exam, tasks)) {
      if (examOfTask.has(t.id)) continue
      examOfTask.set(t.id, exam)
      joinedExams.add(exam.id)
    }
  }

  const make = (base: Omit<ScheduleEntry, 'courseKey' | 'courseColor' | 'day' | 'urgency'>): ScheduleEntry => ({
    ...base,
    courseKey: scheduleKeyOf(base.course),
    courseColor: courseAccentColor(base.course),
    day: Number.isFinite(base.at) ? toLocalDateKey(new Date(base.at)) : null,
    urgency: urgencyOf(base.at, base.done, now)
  })

  const entries: ScheduleEntry[] = []

  for (const task of tasks) {
    const exam = examOfTask.get(task.id)
    const at = parseDueTsClient(task)
    const own = workKindOf(task)
    entries.push(
      make({
        key: `task:${task.id}`,
        kind: exam ? exam.kind : own === 'quiz' || own === 'exam' ? own : 'assignment',
        title: task.title,
        course: task.course,
        at,
        // A dueAt with no time reads as 23:59; a date read from the portal's words keeps its time
        timed: Number.isFinite(at) && (!task.dueAt || /[T ]\d/.test(task.dueAt)),
        done: isItemDone(task),
        task,
        ...(exam ? { exam } : {})
      })
    )
  }

  for (const exam of exams) {
    if (joinedExams.has(exam.id)) continue
    const { at, timed } = localStamp(exam.at)
    entries.push(make({ key: `exam:${exam.id}`, kind: exam.kind, title: exam.title, course: exam.course, at, timed, done: false, exam }))
  }

  const seenBlocks = new Set<string>()
  const pushBlock = (exam: StudyExamView | undefined, examId: string, examTitle: string, course: string, block: StudyBlockView): void => {
    const key = `study:${examId}:${block.id}`
    if (seenBlocks.has(key)) return
    seenBlocks.add(key)
    entries.push(
      make({
        key,
        kind: 'study',
        title: examTitle,
        course,
        at: localStamp(block.day).at,
        timed: false,
        done: block.done,
        minutes: block.minutes,
        topics: block.topics,
        block,
        ...(exam ? { exam } : {})
      })
    )
  }
  for (const exam of exams) for (const block of exam.plan?.blocks ?? []) pushBlock(exam, exam.id, exam.title, exam.course, block)
  // Today's agenda is drawn from the same plans; kept in case a plan outlives its exam's row
  for (const a of study?.agenda ?? []) pushBlock(exams.find((e) => e.id === a.examId), a.examId, a.examTitle, a.course, a.block)

  entries.sort(byTime)

  const byDay = new Map<string, ScheduleEntry[]>()
  const undated: ScheduleEntry[] = []
  for (const e of entries) {
    if (!e.day) {
      undated.push(e)
      continue
    }
    const list = byDay.get(e.day)
    if (list) list.push(e)
    else byDay.set(e.day, [e])
  }

  const courseMap = new Map<string, ScheduleCourse>()
  const courseOf = (name: string): ScheduleCourse | null => {
    const key = scheduleKeyOf(name)
    if (!key) return null
    let c = courseMap.get(key)
    if (!c) {
      c = { key, name: name.trim(), color: courseAccentColor(name), entries: [], open: 0, overdue: 0, dueToday: 0, next: null, nextExam: null }
      courseMap.set(key, c)
    }
    return c
  }
  for (const e of entries) {
    const c = courseOf(e.course)
    if (!c) continue
    c.entries.push(e)
    if (e.done || e.kind === 'study') continue
    c.open++
    if (e.urgency === 'overdue') c.overdue++
    if (e.urgency === 'today') c.dueToday++
    if (!c.next && Number.isFinite(e.at) && e.urgency !== 'overdue') c.next = e
    if (!c.nextExam && (e.kind === 'exam' || e.kind === 'quiz') && e.at >= now.getTime()) c.nextExam = e
  }
  for (const name of study?.courses ?? []) courseOf(name)
  const courses = [...courseMap.values()].sort((a, b) => a.name.localeCompare(b.name))

  const today = toLocalDateKey(now)
  const work = entries.filter((e) => e.kind !== 'study' && !e.done)
  const studyToday = (byDay.get(today) ?? []).filter((e) => e.kind === 'study' && !e.done)
  return {
    today,
    entries,
    byDay,
    undated,
    courses,
    counts: {
      open: work.length,
      overdue: work.filter((e) => e.urgency === 'overdue').length,
      dueToday: work.filter((e) => e.urgency === 'today').length,
      studyBlocksToday: studyToday.length,
      studyMinutesToday: studyToday.reduce((n, e) => n + (e.minutes ?? 0), 0)
    }
  }
}
