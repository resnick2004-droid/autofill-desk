/**
 * Interactive In-App Academic Calendar (`Automate → Calendar`).
 *
 * Displays every swept LMS, Cengage/external-tool, and professor-emailed deadline in a native
 * Month or Week grid (Dark, Midnight & Light themes), with an inline day action panel so the
 * student can run tasks, open prepared deliverables, or review status right inside AutoFill Desk.
 */
import { useMemo, useState } from 'react'
import type React from 'react'
import type { PortalMissionItem, PortalMissionPlan } from '@copilot/shared'
import {
  buildMonthGrid,
  buildWeekGrid,
  courseAccentColor,
  formatShortDueTime,
  toLocalDateKey,
  undatedItemsOf,
  type CalendarRangeMode
} from '../calendar-model'
import { isItemDone, statusOf, whatAppDoes } from '../today-model'
import { Chip, Segmented } from './UiPrimitives'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

export interface MissionCalendarProps {
  items: PortalMissionItem[]
  missionStatus?: PortalMissionPlan['status']
  busy: boolean
  onRunItem: (item: PortalMissionItem) => void
  onOpenDeliverableFolder: (folderPath: string) => void
  onShowInList: () => void
}

export function MissionCalendar({
  items,
  missionStatus,
  busy,
  onRunItem,
  onOpenDeliverableFolder,
  onShowInList
}: MissionCalendarProps): React.JSX.Element {
  const now = useMemo(() => new Date(), [])
  const [rangeMode, setRangeMode] = useState<CalendarRangeMode>('month')
  const [cursor, setCursor] = useState<Date>(() => new Date(now.getFullYear(), now.getMonth(), now.getDate()))
  const [selectedKey, setSelectedKey] = useState<string>(() => toLocalDateKey(now))

  const cells = useMemo(() => {
    return rangeMode === 'month'
      ? buildMonthGrid(cursor.getFullYear(), cursor.getMonth(), items, now)
      : buildWeekGrid(cursor, items, now)
  }, [rangeMode, cursor, items, now])

  const undated = useMemo(() => undatedItemsOf(items), [items])

  const uniqueCourses = useMemo(() => {
    const set = new Set<string>()
    for (const i of items) {
      if (i.course) set.add(i.course)
    }
    return [...set].sort()
  }, [items])

  const selectedCell = useMemo(
    () => cells.find((c) => c.key === selectedKey) ?? cells.find((c) => c.isToday) ?? cells[0],
    [cells, selectedKey]
  )

  const headerTitle = useMemo(() => {
    if (rangeMode === 'month') {
      return cursor.toLocaleDateString([], { month: 'long', year: 'numeric' })
    }
    const first = cells[0]?.date
    const last = cells[6]?.date
    if (!first || !last) return ''
    const sameMonth = first.getMonth() === last.getMonth()
    const a = first.toLocaleDateString([], { month: 'short', day: 'numeric' })
    const b = last.toLocaleDateString([], sameMonth ? { day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
    return `${a} – ${b}`
  }, [rangeMode, cursor, cells])

  const shift = (dir: -1 | 1): void => {
    setCursor((prev) =>
      rangeMode === 'month'
        ? new Date(prev.getFullYear(), prev.getMonth() + dir, 1)
        : new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + dir * 7)
    )
  }

  const jumpToday = (): void => {
    const t = new Date()
    setCursor(new Date(t.getFullYear(), t.getMonth(), t.getDate()))
    setSelectedKey(toLocalDateKey(t))
  }

  const selectedHeading = selectedCell
    ? selectedCell.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
    : ''

  return (
    <div className="af-cal">
      <div className="af-cal-head">
        <div className="af-cal-nav">
          <button type="button" className="af-btn af-btn--sm" onClick={() => shift(-1)} aria-label="Previous">
            ‹
          </button>
          <button type="button" className="af-btn af-btn--sm" onClick={jumpToday}>
            Today
          </button>
          <button type="button" className="af-btn af-btn--sm" onClick={() => shift(1)} aria-label="Next">
            ›
          </button>
          <h2 className="af-cal-title">{headerTitle}</h2>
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

      {uniqueCourses.length > 0 && (
        <div className="af-cal-legend" aria-label="Classes on calendar">
          {uniqueCourses.map((course) => (
            <span key={course} className="af-cal-legend-item">
              <span className="af-cal-dot" style={{ background: courseAccentColor(course) }} />
              {course}
            </span>
          ))}
        </div>
      )}

      <div className="af-cal-weekdays" role="row">
        {WEEKDAYS.map((day) => (
          <div key={day} className="af-cal-weekday" role="columnheader">
            {day}
          </div>
        ))}
      </div>

      <div className={`af-cal-grid ${rangeMode === 'week' ? 'af-cal-grid--week' : ''}`} role="grid">
        {cells.map((cell) => {
          const isSelected = selectedCell?.key === cell.key
          const maxPills = rangeMode === 'week' ? 8 : 3
          const shown = cell.items.slice(0, maxPills)
          const extra = cell.items.length - shown.length
          return (
            <button
              key={cell.key}
              type="button"
              role="gridcell"
              aria-selected={isSelected}
              className={[
                'af-cal-cell',
                !cell.isCurrentMonth && rangeMode === 'month' ? 'is-outside' : '',
                cell.isToday ? 'is-today' : '',
                isSelected ? 'is-selected' : '',
                cell.overdueCount > 0 ? 'has-overdue' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setSelectedKey(cell.key)}
            >
              <div className="af-cal-cell-top">
                <span className="af-cal-daynum">{cell.dayOfMonth}</span>
                {cell.openCount > 0 && (
                  <span className={`af-cal-count ${cell.overdueCount > 0 ? 'is-danger' : ''}`}>
                    {cell.openCount}
                  </span>
                )}
              </div>
              <div className="af-cal-pills">
                {shown.map((item) => {
                  const done = isItemDone(item)
                  const color = courseAccentColor(item.course)
                  const time = formatShortDueTime(item)
                  return (
                    <span
                      key={item.id}
                      className={`af-cal-pill ${done ? 'is-done' : ''}`}
                      style={{ borderLeftColor: color }}
                      title={`${item.course} · ${item.title}${time ? ` (${time})` : ''}`}
                    >
                      <span className="af-cal-pill-text">{item.title}</span>
                      {rangeMode === 'week' && time && <span className="af-cal-pill-time">{time}</span>}
                    </span>
                  )
                })}
                {extra > 0 && <span className="af-cal-more">+{extra} more</span>}
              </div>
            </button>
          )
        })}
      </div>

      {selectedCell && (
        <section className="af-cal-drawer" aria-label={`Deadlines for ${selectedHeading}`}>
          <div className="af-cal-drawer-head">
            <div>
              <h3>{selectedHeading}</h3>
              <p className="af-muted">
                {selectedCell.items.length === 0
                  ? 'Nothing due on this day.'
                  : `${selectedCell.openCount} open · ${selectedCell.doneCount} done`}
              </p>
            </div>
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={onShowInList}>
              View full list
            </button>
          </div>

          {selectedCell.items.length > 0 && (
            <div className="af-cal-drawer-list">
              {selectedCell.items.map((item) => {
                const done = isItemDone(item)
                const st = statusOf(item, missionStatus)
                const time = formatShortDueTime(item)
                const color = courseAccentColor(item.course)
                return (
                  <div key={item.id} className={`af-cal-task ${done ? 'is-done' : ''}`}>
                    <span className="af-cal-dot" style={{ background: color }} />
                    <div className="af-cal-task-main">
                      <div className="af-cal-task-title">
                        <strong>{item.title}</strong>
                        {st && <Chip tone={st.tone}>{st.label}</Chip>}
                        {item.sourceName === 'School Email' && <Chip tone="neutral">Email</Chip>}
                      </div>
                      <div className="af-cal-task-meta">
                        <span>{item.course}</span>
                        {time && <span>· Due {time}</span>}
                        <span>· {whatAppDoes(item)}</span>
                      </div>
                    </div>
                    <div className="af-cal-task-actions">
                      {item.deliverable?.folderPath && (
                        <button
                          type="button"
                          className="af-btn af-btn--sm"
                          onClick={() => onOpenDeliverableFolder(item.deliverable!.folderPath)}
                        >
                          Open files
                        </button>
                      )}
                      {item.url && item.bucket === 'task' && (
                        <button
                          type="button"
                          className={`af-btn af-btn--sm ${!done ? 'af-btn--primary' : ''}`}
                          disabled={busy}
                          onClick={() => onRunItem(item)}
                        >
                          {done ? 'Do it again' : 'Start'}
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {undated.length > 0 && (
        <div className="notice" role="status">
          <span>
            <strong>{undated.length}</strong> item{undated.length === 1 ? '' : 's'} without a due date{' '}
            {undated.length === 1 ? 'is' : 'are'} shown in the <strong>To do</strong> list.
          </span>
          <button type="button" className="af-btn af-btn--sm" onClick={onShowInList}>
            Show To do
          </button>
        </div>
      )}
    </div>
  )
}

