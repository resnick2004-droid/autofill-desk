/**
 * The Calendar tab's grid (UI v2): month and week cells filled from the one schedule
 * (schedule-model.ts), so assignments, quizzes, exams and study blocks sit on the same days they
 * do on Home and in Courses.
 *
 * Pure and local: every entry is placed on its own local calendar day (no UTC off-by-one).
 */
import type { ScheduleEntry } from './schedule-model'

export type CalendarRangeMode = 'month' | 'week'

export interface CalendarDayCell {
  /** Local date key: "YYYY-MM-DD" */
  key: string
  date: Date
  dayOfMonth: number
  isCurrentMonth: boolean
  isToday: boolean
  isPast: boolean
  /** Open first, then by time (the schedule's order). */
  entries: ScheduleEntry[]
  /** Open work, study blocks aside. */
  openCount: number
  overdueCount: number
  doneCount: number
  /** Study blocks still to do. */
  studyCount: number
}

const COURSE_COLORS = [
  '#4f8cff', // cobalt
  '#2bb673', // emerald
  '#f59e0b', // amber
  '#a855f7', // violet
  '#ec4899', // rose
  '#14b8a6', // teal
  '#f97316', // coral
  '#6366f1' // indigo
] as const

const pad2 = (n: number): string => String(n).padStart(2, '0')

export function toLocalDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** Deterministic, consistent accent color per course name. */
export function courseAccentColor(courseName: string): string {
  const clean = (courseName || 'General').trim().toLowerCase()
  let h = 0
  for (let i = 0; i < clean.length; i++) {
    h = (h * 31 + clean.charCodeAt(i)) >>> 0
  }
  return COURSE_COLORS[h % COURSE_COLORS.length]
}

/** "11:59 PM" · "9 AM"; empty for a study block or an entry with no time of day. */
export function entryTime(e: ScheduleEntry): string {
  if (!e.timed || !Number.isFinite(e.at)) return ''
  return new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '')
}

function makeCell(date: Date, currentMonth: number, todayKey: string, nowMs: number, byDay: ReadonlyMap<string, ScheduleEntry[]>): CalendarDayCell {
  const key = toLocalDateKey(date)
  const all = byDay.get(key) ?? []
  const entries = [...all.filter((e) => !e.done), ...all.filter((e) => e.done)]
  let openCount = 0
  let overdueCount = 0
  let doneCount = 0
  let studyCount = 0
  for (const e of entries) {
    if (e.done) doneCount++
    else if (e.kind === 'study') studyCount++
    else {
      openCount++
      if (e.urgency === 'overdue') overdueCount++
    }
  }
  const todayStart = new Date(nowMs)
  todayStart.setHours(0, 0, 0, 0)
  return {
    key,
    date,
    dayOfMonth: date.getDate(),
    isCurrentMonth: date.getMonth() === currentMonth,
    isToday: key === todayKey,
    isPast: date.getTime() < todayStart.getTime(),
    entries,
    openCount,
    overdueCount,
    doneCount,
    studyCount
  }
}

/** A Sunday-to-Saturday month grid (5 or 6 rows, 35 or 42 cells). */
export function buildMonthGrid(year: number, month: number, byDay: ReadonlyMap<string, ScheduleEntry[]>, now: Date = new Date()): CalendarDayCell[] {
  const startDow = new Date(year, month, 1).getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = startDow + daysInMonth <= 35 ? 35 : 42
  const todayKey = toLocalDateKey(now)
  const cells: CalendarDayCell[] = []
  for (let i = 0; i < totalCells; i++) cells.push(makeCell(new Date(year, month, 1 - startDow + i), month, todayKey, now.getTime(), byDay))
  return cells
}

/** The 7-day Sunday-to-Saturday week holding `anchorDate`. */
export function buildWeekGrid(anchorDate: Date, byDay: ReadonlyMap<string, ScheduleEntry[]>, now: Date = new Date()): CalendarDayCell[] {
  const start = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate() - anchorDate.getDay())
  const todayKey = toLocalDateKey(now)
  const cells: CalendarDayCell[] = []
  for (let i = 0; i < 7; i++) cells.push(makeCell(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), anchorDate.getMonth(), todayKey, now.getTime(), byDay))
  return cells
}

/** The next `days` days from today (Home's This Week strip). */
export function buildDayStrip(byDay: ReadonlyMap<string, ScheduleEntry[]>, now: Date = new Date(), days = 7): CalendarDayCell[] {
  const todayKey = toLocalDateKey(now)
  const cells: CalendarDayCell[] = []
  for (let i = 0; i < days; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)
    cells.push(makeCell(d, d.getMonth(), todayKey, now.getTime(), byDay))
  }
  return cells
}
