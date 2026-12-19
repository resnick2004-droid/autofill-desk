/**
 * The Calendar tab's month and week views and its Selected Day Inspector (UI v3).
 *
 * Every entry comes from the one schedule (schedule-model.ts): homework (assignments, quizzes,
 * exams) and practice blocks, each as the same pill it is on Home. A pill opens what it is: a
 * practice block opens its practice session, homework opens the Homework page. The inspector lists
 * the chosen day with one action per entry: Start homework (through the shared starter, which asks
 * before anything is handed in) or Practise.
 */
import { useEffect, useMemo, useState } from 'react'
import type React from 'react'
import type { PortalMissionPlan } from '@copilot/shared'
import { buildMonthGrid, buildWeekGrid, entryTime, toLocalDateKey, type CalendarRangeMode } from '../calendar-model'
import { scheduleCellTone, schedulePill, type ScheduleEntry, type UnifiedSchedule } from '../schedule-model'
import { statusOf, whatAppDoes } from '../today-model'
import { BLOCK_WORDS } from '../study-words'
import { Chip, Pill, Segmented } from './UiPrimitives'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

const KIND_WORDS: Record<ScheduleEntry['kind'], string> = { assignment: 'Homework', quiz: 'Quiz', exam: 'Exam', study: 'Practice' }

export interface MissionCalendarProps {
  schedule: UnifiedSchedule
  missionStatus?: PortalMissionPlan['status']
  /** A run or a check is on: Start waits. */
  busy: boolean
  onStartTask: (entry: ScheduleEntry) => void
  onStartStudy: (entry: ScheduleEntry) => void
  /** A homework pill was pressed: show the task on the Homework page. */
  onOpenTask: (entry: ScheduleEntry) => void
  onOpenCourse: (course: string) => void
  onOpenFolder: (folderPath: string) => void
  /** The day to open on and select (local "YYYY-MM-DD"), e.g. a day clicked on Home's week strip; today when absent */
  initialDay?: string | null
}

/** "YYYY-MM-DD" as a local date at midnight; null when it is not one */
function dayFromKey(key: string | null | undefined): Date | null {
  const m = (key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}

export function MissionCalendar({ schedule, missionStatus, busy, onStartTask, onStartStudy, onOpenTask, onOpenCourse, onOpenFolder, initialDay }: MissionCalendarProps): React.JSX.Element {
  // Today rolls over at midnight with the window left open: the clock is read again each minute
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])
  const [rangeMode, setRangeMode] = useState<CalendarRangeMode>('month')
  const [cursor, setCursor] = useState<Date>(() => dayFromKey(initialDay) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate()))
  const [selectedKey, setSelectedKey] = useState<string>(() => (dayFromKey(initialDay) ? (initialDay as string) : toLocalDateKey(now)))
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())

  const byDay = useMemo(() => {
    if (hidden.size === 0) return schedule.byDay
    const out = new Map<string, ScheduleEntry[]>()
    for (const [day, list] of schedule.byDay) out.set(day, list.filter((e) => !hidden.has(e.courseKey)))
    return out
  }, [schedule.byDay, hidden])

  const cells = useMemo(
    () => (rangeMode === 'month' ? buildMonthGrid(cursor.getFullYear(), cursor.getMonth(), byDay, now) : buildWeekGrid(cursor, byDay, now)),
    [rangeMode, cursor, byDay, now]
  )
  const selected = cells.find((c) => c.key === selectedKey) ?? cells.find((c) => c.isToday) ?? cells[0]
  const courses = schedule.courses.filter((c) => c.entries.some((e) => e.day))

  const headerTitle = (() => {
    if (rangeMode === 'month') return cursor.toLocaleDateString([], { month: 'long', year: 'numeric' })
    const first = cells[0]?.date
    const last = cells[6]?.date
    if (!first || !last) return ''
    const a = first.toLocaleDateString([], { month: 'short', day: 'numeric' })
    // Day and year alone would read "2026 (day: 19)" in some languages: the month always goes with the day
    const b = last.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
    return `${a} – ${b}`
  })()

  const shift = (dir: -1 | 1): void =>
    setCursor((prev) => (rangeMode === 'month' ? new Date(prev.getFullYear(), prev.getMonth() + dir, 1) : new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + dir * 7)))
  const jumpToday = (): void => {
    const t = new Date()
    setCursor(new Date(t.getFullYear(), t.getMonth(), t.getDate()))
    setSelectedKey(toLocalDateKey(t))
  }
  const toggleCourse = (key: string): void =>
    setHidden((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const heading = selected ? selected.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }) : ''

  return (
    <div className="cal-layout">
      <section className="bento-card cal-main" aria-label="Calendar">
        <div className="cal-head">
          <div className="cal-nav">
            <button type="button" className="af-btn af-btn--sm" onClick={() => shift(-1)} aria-label="Previous">
              ‹
            </button>
            <button type="button" className="af-btn af-btn--sm" onClick={jumpToday}>
              Today
            </button>
            <button type="button" className="af-btn af-btn--sm" onClick={() => shift(1)} aria-label="Next">
              ›
            </button>
            <h2 className="cal-title">{headerTitle}</h2>
          </div>
          <Segmented<CalendarRangeMode>
            label="Calendar range"
            value={rangeMode}
            onChange={setRangeMode}
            options={[
              { value: 'month', label: 'Month' },
              { value: 'week', label: 'Week' }
            ]}
          />
        </div>

        {courses.length > 0 && (
          <div className="cal-legend" aria-label="Show or hide a course">
            {courses.map((c) => (
              <button key={c.key} type="button" className={`cal-legend-item ${hidden.has(c.key) ? 'is-off' : ''}`} aria-pressed={!hidden.has(c.key)} onClick={() => toggleCourse(c.key)}>
                <span className="course-dot" style={{ background: c.color }} />
                {c.name}
              </button>
            ))}
          </div>
        )}

        {rangeMode === 'month' && (
          <div className="cal-weekdays" role="row">
            {WEEKDAYS.map((d) => (
              <div key={d} className="cal-weekday" role="columnheader">
                {d}
              </div>
            ))}
          </div>
        )}

        <div className={`cal-grid ${rangeMode === 'week' ? 'cal-grid--week' : ''}`} role="grid">
          {cells.map((cell) => {
            const max = rangeMode === 'week' ? 12 : 3
            const shown = cell.entries.slice(0, max)
            const extra = cell.entries.length - shown.length
            const dayName = cell.date.toLocaleDateString([], { weekday: 'short' })
            return (
              // The cell selects its day for a click on empty space; each pill inside is its own button
              <div
                key={cell.key}
                role="gridcell"
                tabIndex={0}
                aria-selected={selected?.key === cell.key}
                aria-label={cell.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
                className={['cal-cell', !cell.isCurrentMonth && rangeMode === 'month' ? 'is-outside' : '', cell.isToday ? 'is-today' : '', selected?.key === cell.key ? 'is-selected' : '']
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => setSelectedKey(cell.key)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    setSelectedKey(cell.key)
                  }
                }}
              >
                <span className="cal-daylabel">
                  {rangeMode === 'week' && <span className="cal-dayname">{dayName}</span>}
                  <span className="cal-daynum">{cell.dayOfMonth}</span>
                </span>
                <span className="cal-pills">
                  {shown.map((e) => {
                    const tone = scheduleCellTone(e)
                    const practice = e.kind === 'study'
                    return (
                      <button
                        key={e.key}
                        type="button"
                        className={`cal-pill pill--${tone} ${practice ? 'cal-pill--practice' : 'cal-pill--homework'} ${e.done ? 'is-done' : ''}`}
                        style={{ borderLeftColor: e.courseColor }}
                        title={`${KIND_WORDS[e.kind]} · ${e.course} · ${e.title}`}
                        aria-label={`${practice ? 'Practise' : 'Open'}: ${KIND_WORDS[e.kind]}, ${e.title}, ${e.course}`}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setSelectedKey(cell.key)
                          if (practice) onStartStudy(e)
                          else onOpenTask(e)
                        }}
                      >
                        {rangeMode === 'week' && <span className="cal-pill-kind">{KIND_WORDS[e.kind]}</span>}
                        <span className="cal-pill-text">{practice ? `${rangeMode === 'month' ? 'Practise: ' : ''}${e.topics?.join(', ') || e.title}` : e.title}</span>
                        {rangeMode === 'week' && entryTime(e) && <span className="cal-pill-time">{entryTime(e)}</span>}
                      </button>
                    )
                  })}
                  {extra > 0 && <span className="cal-more">+{extra} more</span>}
                </span>
              </div>
            )
          })}
        </div>

        {schedule.undated.length > 0 && (
          <p className="cal-undated">
            {schedule.undated.length} item{schedule.undated.length === 1 ? ' has' : 's have'} no due date and {schedule.undated.length === 1 ? 'is' : 'are'} listed on Home.
          </p>
        )}
      </section>

      {selected && (
        <aside className="bento-card cal-inspector" aria-label={`What is on ${heading}`}>
          <div className="bento-card-head">
            <div>
              <h2 className="bento-card-title">{heading}</h2>
              <p className="bento-card-sub">
                {selected.entries.length === 0
                  ? 'Nothing on this day.'
                  : [selected.openCount ? `${selected.openCount} due` : '', selected.studyCount ? `${selected.studyCount} to study` : '', selected.doneCount ? `${selected.doneCount} done` : ''].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
          <div className="inspector-list">
            {selected.entries.map((e) => (
              <InspectorRow key={e.key} entry={e} missionStatus={missionStatus} busy={busy} onStartTask={onStartTask} onStartStudy={onStartStudy} onOpenCourse={onOpenCourse} onOpenFolder={onOpenFolder} />
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}

function InspectorRow({
  entry: e,
  missionStatus,
  busy,
  onStartTask,
  onStartStudy,
  onOpenCourse,
  onOpenFolder
}: { entry: ScheduleEntry } & Pick<MissionCalendarProps, 'missionStatus' | 'busy' | 'onStartTask' | 'onStartStudy' | 'onOpenCourse' | 'onOpenFolder'>): React.JSX.Element {
  const pill = schedulePill(e)
  const task = e.task
  const status = task ? statusOf(task, missionStatus) : null
  const time = entryTime(e)
  const runnable = Boolean(task?.url) && task?.bucket === 'task'
  return (
    <div className={`inspector-row ${e.done ? 'is-done' : ''}`}>
      <span className="course-dot" style={{ background: e.courseColor }} />
      <div className="inspector-main">
        <div className="inspector-title">
          <strong>{e.kind === 'study' && e.block ? `Practise · ${BLOCK_WORDS[e.block.kind]}: ${e.topics?.join(', ') || e.title}` : e.title}</strong>
        </div>
        <div className="inspector-meta">
          <button type="button" className="af-link-btn" onClick={() => onOpenCourse(e.course)}>
            {e.course}
          </button>
          {time && <span>· {e.kind === 'exam' || e.kind === 'quiz' ? '' : 'Due '}{time}</span>}
          {e.kind === 'study' ? <span>· for {e.title}</span> : task ? <span>· {whatAppDoes(task)}</span> : null}
        </div>
        <div className="inspector-chips">
          {pill ? <Pill tone={pill.tone}>{pill.label}</Pill> : <Pill tone="neutral">{KIND_WORDS[e.kind]}</Pill>}
          {status && <Chip tone={status.tone}>{status.label}</Chip>}
        </div>
      </div>
      <div className="inspector-actions">
        {task?.deliverable?.folderPath && (
          <button type="button" className="af-btn af-btn--sm" onClick={() => onOpenFolder(task.deliverable!.folderPath)}>
            Open files
          </button>
        )}
        {e.kind === 'study' && !e.done && (
          <button type="button" className="af-btn af-btn--sm study-start" onClick={() => onStartStudy(e)}>
            Practise
          </button>
        )}
        {e.kind !== 'study' && runnable && (
          <button type="button" className="af-btn af-btn--sm" disabled={busy} onClick={() => onStartTask(e)}>
            {e.done ? 'Do it again' : 'Start'}
          </button>
        )}
      </div>
    </div>
  )
}
