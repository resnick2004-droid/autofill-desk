/**
 * Courses (UI v2): a strip of the student's courses across the top, one course below it
 * (CourseHome: progress, modules & mastery, upcoming work, exams, autopilot override), and the
 * class list (ClassesPanel) at the strip's end. A study session, an exam's plan or the guide opens
 * on StudyCourse, two levels deep at most. Study's overview is AutoFillApp's, passed down.
 */
import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import type { AutoFillState, DiscoveredClassCandidate, PortalMissionPlan, StudyOverview } from '@copilot/shared'
import type { CoursesFocus } from '../constants'
import { scheduleKeyOf, type UnifiedSchedule } from '../schedule-model'
import { minutesWords } from '../study-words'
import { ClassesPanel } from '../components/ClassesPanel'
import { StudyCourse, type CourseView } from './study/StudyCourse'
import { CourseHome } from './courses/CourseHome'

export interface CoursesTabProps {
  schedule: UnifiedSchedule
  overview: StudyOverview | null
  onOverview: (o: StudyOverview) => void
  focus: CoursesFocus | null
  onFocusDone: () => void
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  running: boolean
  busy: boolean
  noKey: boolean
  deepCourses: boolean
  portalScanning: boolean
  setPortalScanning: (v: boolean) => void
  portalErr: string
  setPortalErr: (v: string) => void
  classCandidates: DiscoveredClassCandidate[] | null
  setClassCandidates: React.Dispatch<React.SetStateAction<DiscoveredClassCandidate[] | null>>
  openHome: () => void
}

const DAILY_CHOICES = [30, 45, 60, 90, 120, 180]
const CLASSES = '__classes__'

export function CoursesTab(props: CoursesTabProps): React.JSX.Element {
  const { schedule, overview, onOverview, focus, onFocusDone, state } = props
  const study = window.studyApi
  const courses = schedule.courses
  // Opens on the course with the soonest open work (the schedule's order), else the first one
  const [selected, setSelected] = useState<string>(() =>
    props.classCandidates || courses.length === 0 ? CLASSES : (schedule.entries.find((e) => !e.done && e.kind !== 'study')?.courseKey ?? courses[0].key)
  )
  const [open, setOpen] = useState<{ course: string; examId?: string; view: CourseView; n: number } | null>(null)
  // The student (or the sidebar's portal pill) chose Your classes: courses arriving later leave it open
  const pickedClasses = useRef(false)
  const pickClasses = (): void => {
    pickedClasses.current = true
    setSelected(CLASSES)
  }

  // The overview and the list load after the tab: once courses arrive, open the one with the soonest open work
  const firstWithWork = courses.length === 0 ? null : (schedule.entries.find((e) => !e.done && e.kind !== 'study')?.courseKey ?? courses[0].key)
  useEffect(() => {
    if (selected === CLASSES && !pickedClasses.current && !props.classCandidates && firstWithWork) setSelected(firstWithWork)
  }, [selected, firstWithWork, props.classCandidates])

  // A request from another tab (Start on a study block, a course on Home, classes to confirm)
  const handled = useRef(0)
  useEffect(() => {
    if (!focus || handled.current === focus.n) return
    handled.current = focus.n
    if (focus.classes) {
      pickClasses()
      setOpen(null)
    } else if (focus.course) {
      const key = scheduleKeyOf(focus.course)
      if (courses.some((c) => c.key === key)) setSelected(key)
      setOpen(focus.view ? { course: focus.course, examId: focus.examId, view: focus.view, n: focus.n } : null)
    }
    onFocusDone()
  }, [focus, courses, onFocusDone])

  // Classes found by a check open the list to confirm them
  useEffect(() => {
    if (props.classCandidates) setSelected(CLASSES)
  }, [props.classCandidates])

  const course = courses.find((c) => c.key === selected)
  const showClasses = selected === CLASSES || !course

  if (open && study && overview) {
    const exam = open.examId ? overview.exams.find((e) => e.id === open.examId) : undefined
    return (
      <StudyCourse
        key={open.n}
        api={study}
        course={exam?.course ?? open.course}
        exam={exam}
        today={overview.today}
        initialView={open.view}
        backLabel="Courses"
        onBack={() => setOpen(null)}
        onOverview={onOverview}
      />
    )
  }

  return (
    <div className="dash-page v2-page courses-page">
      <header className="dash-page-head">
        <div>
          <h1>Courses</h1>
          <p>Each course’s work, how well you know it, and how far the app goes on it.</p>
        </div>
        {study && overview && (
          <label className="study-daily">
            <span>Study time a day</span>
            <select className="af-select af-select--sm" value={overview.dailyMinutes} onChange={(e) => void study.setDailyMinutes(Number(e.target.value)).then(onOverview, () => undefined)}>
              {[...new Set([...DAILY_CHOICES, overview.dailyMinutes])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {minutesWords(m)}
                  </option>
                ))}
            </select>
          </label>
        )}
      </header>

      <nav className="course-strip" aria-label="Your courses">
        {courses.map((c) => (
          <button key={c.key} type="button" className={`course-chip ${selected === c.key ? 'is-active' : ''}`} aria-current={selected === c.key ? 'page' : undefined} onClick={() => setSelected(c.key)}>
            <span className="course-dot" style={{ background: c.color }} />
            <span className="course-chip-name">{c.name}</span>
            {c.open > 0 && <span className={`course-chip-count ${c.overdue > 0 ? 'is-overdue' : ''}`}>{c.open}</span>}
          </button>
        ))}
        <button type="button" className={`course-chip course-chip--classes ${showClasses ? 'is-active' : ''}`} aria-current={showClasses ? 'page' : undefined} onClick={pickClasses}>
          Your classes
          <span className="course-chip-count">{state.courseMap.length}</span>
        </button>
      </nav>

      {props.portalErr && (
        <div className="notice notice--danger" role="alert">
          <span>{props.portalErr}</span>
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => props.setPortalErr('')}>
            Dismiss
          </button>
        </div>
      )}

      {showClasses ? (
        <ClassesPanel
          state={state}
          mission={props.mission}
          setMission={props.setMission}
          applyState={props.applyState}
          running={props.running}
          noKey={props.noKey}
          deepCourses={props.deepCourses}
          portalScanning={props.portalScanning}
          setPortalScanning={props.setPortalScanning}
          setPortalErr={props.setPortalErr}
          classCandidates={props.classCandidates}
          setClassCandidates={props.setClassCandidates}
          onConfirmed={props.openHome}
        />
      ) : (
        <CourseHome
          key={course.key}
          course={course}
          overview={overview}
          onOverview={onOverview}
          mission={props.mission}
          setMission={props.setMission}
          submitOff={state.submitOff}
          busy={props.busy}
          onOpen={(view, examId) => setOpen({ course: course.name, examId, view, n: Date.now() })}
        />
      )}
    </div>
  )
}
