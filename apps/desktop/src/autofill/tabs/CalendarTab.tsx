/**
 * Calendar (UI v2): every assignment, quiz, exam and study block on its day, from the one schedule
 * Home and Courses read (useUnifiedSchedule). Start on a task runs it through the shared starter
 * (Fill and Submit asks first); Start on a study block opens its session in Courses.
 */
import type React from 'react'
import type { PortalMissionPlan } from '@copilot/shared'
import { MissionCalendar } from '../components/MissionCalendar'
import { useTaskStarter } from '../components/TaskStarter'
import type { ScheduleEntry, UnifiedSchedule } from '../schedule-model'

export interface CalendarTabProps {
  schedule: UnifiedSchedule
  mission: PortalMissionPlan | null
  submitOff: boolean
  /** A run or a check is on. */
  busy: boolean
  openStudy: (entry: ScheduleEntry) => void
  openCourse: (course: string) => void
  /** The day to open on (a day clicked on Home's week strip); today when absent */
  initialDay?: string | null
}

export function CalendarTab({ schedule, mission, submitOff, busy, openStudy, openCourse, initialDay }: CalendarTabProps): React.JSX.Element {
  const starter = useTaskStarter(submitOff)
  const { counts } = schedule
  const summary = [
    counts.overdue ? `${counts.overdue} overdue` : '',
    `${counts.dueToday} due today`,
    counts.studyBlocksToday ? `${counts.studyMinutesToday} min of study today` : ''
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="dash-page v2-page">
      <header className="dash-page-head">
        <div>
          <h1>Calendar</h1>
          <p>{summary}</p>
        </div>
      </header>
      {starter.confirm}
      <MissionCalendar
        schedule={schedule}
        missionStatus={mission?.status}
        busy={busy || starter.asking}
        onStartTask={(e) => e.task && starter.start(e.task)}
        onStartStudy={openStudy}
        onOpenCourse={openCourse}
        onOpenFolder={(p) => void window.autofillApi?.openLocalPath(p)}
        initialDay={initialDay}
      />
    </div>
  )
}
