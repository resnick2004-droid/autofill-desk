/**
 * Home (UI v2): a two-column Bento page. The left column is the to-do list with a Start on each
 * row (TodayTab.tsx, the list's engine); the right column holds four cards read from the one
 * schedule (useUnifiedSchedule): Today's Study Plan, This Week, Active Courses, Autopilot & Voice.
 */
import { useMemo } from 'react'
import type React from 'react'
import { PORTAL_COMPLETION_MODES, type StudyOverview } from '@copilot/shared'
import { buildDayStrip } from '../calendar-model'
import { countdownWords, minutesWords, BLOCK_WORDS } from '../study-words'
import type { ScheduleEntry, UnifiedSchedule } from '../schedule-model'
import { BentoCard, Pill } from '../components/UiPrimitives'
import { TodayTab, type TodayTabProps } from './TodayTab'

export interface HomeTabProps extends Omit<TodayTabProps, 'side'> {
  schedule: UnifiedSchedule
  /** A study block was ticked off: the new overview. */
  onOverview: (overview: StudyOverview) => void
  openStudy: (entry: ScheduleEntry) => void
  openCourse: (course: string) => void
  /** The Calendar, on `day` (local "YYYY-MM-DD") when one was clicked */
  openCalendar: (day?: string) => void
  openVoice: () => void
}

export function HomeTab({ schedule, onOverview, openStudy, openCourse, openCalendar, openVoice, ...list }: HomeTabProps): React.JSX.Element {
  // The schedule's exam / quiz tasks: the list's type chip names them as the Calendar does
  const scheduleKinds = useMemo(() => {
    const out = new Map<string, 'exam' | 'quiz'>()
    for (const e of schedule.entries) if (e.task && (e.kind === 'exam' || e.kind === 'quiz')) out.set(e.task.id, e.kind)
    return out
  }, [schedule.entries])
  const side = (
    <>
      <StudyPlanCard schedule={schedule} onOverview={onOverview} openStudy={openStudy} openCourses={() => openCourse('')} />
      <WeekStripCard schedule={schedule} openCalendar={openCalendar} />
      <ActiveCoursesCard schedule={schedule} openCourse={openCourse} />
      <AutopilotCard state={list.state} openSettings={list.openSettings} openVoice={openVoice} />
    </>
  )
  return <TodayTab {...list} side={side} scheduleKinds={scheduleKinds} />
}

export function StudyPlanCard({
  schedule,
  onOverview,
  openStudy,
  openCourses
}: {
  schedule: UnifiedSchedule
  onOverview: (o: StudyOverview) => void
  openStudy: (entry: ScheduleEntry) => void
  openCourses: () => void
}): React.JSX.Element {
  const blocks = (schedule.byDay.get(schedule.today) ?? []).filter((e) => e.kind === 'study')
  const left = blocks.filter((e) => !e.done).reduce((n, e) => n + (e.minutes ?? 0), 0)
  const mark = (e: ScheduleEntry, done: boolean): void => {
    const study = window.studyApi
    if (!study || !e.exam || !e.block) return
    void study.markBlock(e.exam.id, e.block.id, done).then(onOverview, () => undefined)
  }
  const nextExam = schedule.entries.find((e) => (e.kind === 'exam' || e.kind === 'quiz') && !e.done && e.urgency !== 'overdue')
  return (
    <BentoCard title="Today’s Study Plan" subtitle={blocks.length ? `${minutesWords(left)} left` : undefined}>
      {blocks.length === 0 ? (
        <div className="bento-empty">
          <p>Nothing to study today.</p>
          {nextExam ? (
            <p className="af-muted">
              Next: {nextExam.title} · {nextExam.exam ? countdownWords(nextExam.exam.daysLeft) : nextExam.course}
            </p>
          ) : (
            <button type="button" className="af-link-btn" onClick={openCourses}>
              Add an exam in Courses
            </button>
          )}
        </div>
      ) : (
        <div className="bento-list">
          {blocks.map((e) => (
            <div key={e.key} className={`bento-row ${e.done ? 'is-done' : ''}`}>
              <input type="checkbox" checked={e.done} aria-label={`Studied: ${e.title}`} onChange={(ev) => mark(e, ev.target.checked)} />
              <span className="course-dot" style={{ background: e.courseColor }} />
              <span className="bento-row-text">
                <strong>
                  {e.block ? BLOCK_WORDS[e.block.kind] : 'Study'}
                  {e.topics?.length ? `: ${e.topics.join(', ')}` : ''}
                </strong>
                <small>
                  {e.course} · {e.title} · {minutesWords(e.minutes ?? 0)}
                </small>
              </span>
              {!e.done && (
                <button type="button" className="af-btn af-btn--sm af-btn--go study-start" onClick={() => openStudy(e)}>
                  Start
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </BentoCard>
  )
}

function WeekStripCard({ schedule, openCalendar }: { schedule: UnifiedSchedule; openCalendar: (day?: string) => void }): React.JSX.Element {
  const days = buildDayStrip(schedule.byDay)
  return (
    <BentoCard
      title="This Week"
      action={
        <button type="button" className="af-link-btn" onClick={() => openCalendar()}>
          Calendar
        </button>
      }
    >
      <div className="week-strip">
        {days.map((d) => (
          <button key={d.key} type="button" className={`week-day ${d.isToday ? 'is-today' : ''}`} onClick={() => openCalendar(d.key)} title={d.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}>
            <span className="week-day-name">{d.isToday ? 'Today' : d.date.toLocaleDateString([], { weekday: 'short' })}</span>
            <span className="week-day-num">{d.dayOfMonth}</span>
            <span className="week-day-marks">
              {d.overdueCount > 0 && <span className="week-mark week-mark--overdue" aria-label={`${d.overdueCount} overdue`} />}
              {d.openCount - d.overdueCount > 0 && <span className="week-mark week-mark--due" aria-label={`${d.openCount - d.overdueCount} due`} />}
              {d.studyCount > 0 && <span className="week-mark week-mark--study" aria-label={`${d.studyCount} to study`} />}
            </span>
            <span className="week-day-count">{d.openCount > 0 ? d.openCount : ''}</span>
          </button>
        ))}
      </div>
    </BentoCard>
  )
}

export function ActiveCoursesCard({ schedule, openCourse }: { schedule: UnifiedSchedule; openCourse: (course: string) => void }): React.JSX.Element {
  const active = schedule.courses.filter((c) => c.open > 0 || c.nextExam)
  return (
    <BentoCard title="Active Courses">
      {active.length === 0 ? (
        <p className="bento-empty af-muted">Courses with work due show up here.</p>
      ) : (
        <div className="bento-list">
          {active.map((c) => (
            <button key={c.key} type="button" className="bento-row bento-row--link" onClick={() => openCourse(c.name)}>
              <span className="course-dot" style={{ background: c.color }} />
              <span className="bento-row-text">
                <strong>{c.name}</strong>
                <small>
                  {c.open} open
                  {c.nextExam ? ` · ${c.nextExam.kind === 'quiz' ? 'Quiz' : 'Exam'} ${c.nextExam.exam ? countdownWords(c.nextExam.exam.daysLeft).toLowerCase() : ''}` : ''}
                </small>
              </span>
              {c.overdue > 0 ? <Pill tone="overdue">{c.overdue} overdue</Pill> : c.dueToday > 0 ? <Pill tone="due">{c.dueToday} today</Pill> : null}
            </button>
          ))}
        </div>
      )}
    </BentoCard>
  )
}

function AutopilotCard({ state, openSettings, openVoice }: { state: TodayTabProps['state']; openSettings: TodayTabProps['openSettings']; openVoice: () => void }): React.JSX.Element {
  const mode = PORTAL_COMPLETION_MODES.find((m) => m.value === state.defaultCompletionMode)
  const voice = state.writingVoice
  // The samples typed or pasted on My Voice and the past posts learned from the portal, as Settings counts them
  const samples = voice.samples.length + (voice.learning?.samples.length ?? 0)
  const voiceWords = voice.strength === 'off' ? 'Off' : `${voice.strength === 'match' ? 'Matches your writing' : 'A light touch'} · ${samples} sample${samples === 1 ? '' : 's'}`
  return (
    <BentoCard title="Autopilot & Voice">
      <div className="bento-list">
        <div className="bento-row">
          <span className="bento-row-text">
            <strong>New tasks: {mode?.label ?? 'Review first'}</strong>
            <small>{state.submitOff ? 'Submitting is turned off: nothing is sent' : (mode?.description ?? '')}</small>
          </span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => openSettings('modes')}>
            Change
          </button>
        </div>
        <div className="bento-row">
          <span className="bento-row-text">
            <strong>Your voice: {voiceWords}</strong>
            <small>How drafts sound like you</small>
          </span>
          <button type="button" className="af-btn af-btn--sm" onClick={openVoice}>
            My Voice
          </button>
        </div>
      </div>
    </BentoCard>
  )
}
