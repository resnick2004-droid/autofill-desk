/**
 * Pure local calendar model for AutoFill Desk's in-app Academic Calendar (`Automate → Calendar`).
 *
 * Zero external dependencies, zero UTC off-by-one shifts: every swept LMS, Cengage/external-tool,
 * and professor-emailed item is bucketed onto its exact local calendar date.
 */
import type { PortalMissionItem } from '@copilot/shared'
import { parseDueTsClient } from './constants'
import { isItemDone } from './today-model'

export type CalendarRangeMode = 'month' | 'week'

export interface CalendarDayCell {
  /** Local date key: "YYYY-MM-DD" */
  key: string
  date: Date
  dayOfMonth: number
  isCurrentMonth: boolean
  isToday: boolean
  isPast: boolean
  items: PortalMissionItem[]
  openCount: number
  overdueCount: number
  doneCount: number
}

const COURSE_COLORS = [
  '#4f8cff', // cobalt
  '#2bb673', // emerald
  '#f59e0b', // amber
  '#a855f7', // violet
  '#ec4899', // rose
  '#14b8a6', // teal
  '#f97316', // coral
  '#6366f1'  // indigo
] as const

const pad2 = (n: number): string => String(n).padStart(2, '0')

export function toLocalDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function itemDueTimestamp(item: PortalMissionItem): number {
  return parseDueTsClient(item)
}

export function itemDateKey(item: PortalMissionItem): string | null {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return null
  return toLocalDateKey(new Date(ts))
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

export function formatShortDueTime(item: PortalMissionItem): string {
  const ts = parseDueTsClient(item)
  if (!Number.isFinite(ts)) return ''
  return new Date(ts)
    .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    .replace(':00', '')
}

function groupItemsByDate(items: readonly PortalMissionItem[]): Map<string, PortalMissionItem[]> {
  const byDay = new Map<string, PortalMissionItem[]>()
  for (const item of items) {
    const key = itemDateKey(item)
    if (!key) continue
    const list = byDay.get(key)
    if (list) list.push(item)
    else byDay.set(key, [item])
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => {
      const da = isItemDone(a) ? 1 : 0
      const db = isItemDone(b) ? 1 : 0
      if (da !== db) return da - db
      return parseDueTsClient(a) - parseDueTsClient(b)
    })
  }
  return byDay
}

function makeCell(
  date: Date,
  currentMonth: number,
  todayKey: string,
  nowMs: number,
  byDay: Map<string, PortalMissionItem[]>
): CalendarDayCell {
  const key = toLocalDateKey(date)
  const items = byDay.get(key) ?? []
  let openCount = 0
  let overdueCount = 0
  let doneCount = 0
  for (const it of items) {
    if (isItemDone(it)) {
      doneCount++
    } else {
      openCount++
      const ts = parseDueTsClient(it)
      if (Number.isFinite(ts) && ts < nowMs) overdueCount++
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
    items,
    openCount,
    overdueCount,
    doneCount
  }
}

/** Builds a clean Sunday-to-Saturday month grid (5 or 6 rows, 35 or 42 cells). */
export function buildMonthGrid(
  year: number,
  month: number,
  items: readonly PortalMissionItem[],
  now: Date = new Date()
): CalendarDayCell[] {
  const firstOfMonth = new Date(year, month, 1)
  const startDow = firstOfMonth.getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = startDow + daysInMonth <= 35 ? 35 : 42

  const byDay = groupItemsByDate(items)
  const todayKey = toLocalDateKey(now)
  const nowMs = now.getTime()

  const cells: CalendarDayCell[] = []
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(year, month, 1 - startDow + i)
    cells.push(makeCell(d, month, todayKey, nowMs, byDay))
  }
  return cells
}

/** Builds a 7-day Sunday-to-Saturday week grid containing `anchorDate`. */
export function buildWeekGrid(
  anchorDate: Date,
  items: readonly PortalMissionItem[],
  now: Date = new Date()
): CalendarDayCell[] {
  const start = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate() - anchorDate.getDay())
  const byDay = groupItemsByDate(items)
  const todayKey = toLocalDateKey(now)
  const nowMs = now.getTime()

  const cells: CalendarDayCell[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    cells.push(makeCell(d, anchorDate.getMonth(), todayKey, nowMs, byDay))
  }
  return cells
}

/** Returns items that have no parseable due date so the calendar never silently hides them. */
export function undatedItemsOf(items: readonly PortalMissionItem[]): PortalMissionItem[] {
  return items.filter((i) => itemDateKey(i) === null)
}

