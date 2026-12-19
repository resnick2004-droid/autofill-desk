/**
 * One course in Courses: a header (code, name, school site, files read) and two tabs.
 *   Overview              units by week, the next test with Practise, the course's AI rule
 *   Grades and feedback   each graded item with its score and the instructor's comment
 * Everything comes from the Course Model through `studyApi.coursePage` and is read only. A practice
 * session, a test's plan or the guide open on StudyCourse (onOpen).
 */
import { useEffect, useState } from 'react'
import type React from 'react'
import type { CoursePageView, PortalMissionPlan, StudyOverview } from '@copilot/shared'
import type { ScheduleCourse } from '../../schedule-model'
import type { CourseView } from '../study/StudyCourse'
import { CourseGrades } from './CourseGrades'
import { CourseMore } from './CourseMore'
import { CourseOverview } from './CourseOverview'

export interface CourseHomeProps {
  course: ScheduleCourse
  overview: StudyOverview | null
  onOverview: (o: StudyOverview) => void
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  /** A run or a check is on. */
  busy: boolean
  onOpen: (view: CourseView, examId?: string) => void
}

type CourseTabId = 'overview' | 'grades'

export function CourseHome({ course, overview, onOverview, mission, setMission, busy, onOpen }: CourseHomeProps): React.JSX.Element {
  const study = window.studyApi
  const [page, setPage] = useState<CoursePageView | null>(null)
  const [tab, setTab] = useState<CourseTabId>('overview')
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    let live = true
    setPage(null)
    if (study) void study.coursePage(course.name).then((v) => live && setPage(v), () => undefined)
    return () => {
      live = false
    }
  }, [study, course.name])

  const tabs: Array<{ id: CourseTabId; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'grades', label: `Grades and feedback${page && page.grades.length > 0 ? ` (${page.grades.length})` : ''}` }
  ]
  const move = (e: React.KeyboardEvent, i: number): void => {
    const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : -1
    if (next < 0) return
    e.preventDefault()
    setTab(tabs[next].id)
    document.getElementById(`course-tab-${tabs[next].id}`)?.focus()
  }

  return (
    <div className="course-page">
      <section className="bento-card course-head" aria-label={course.name}>
        <span className="course-dot" style={{ background: course.color }} />
        <div className="course-head-text">
          {page?.code && <span className="course-code">{page.code}</span>}
          <h2>{page?.name || course.name}</h2>
          <p className="af-muted">
            {page
              ? [page.portal ? `From ${page.portal}` : '', page.filesRead > 0 ? `${page.filesRead} file${page.filesRead === 1 ? '' : 's'} read` : 'No files read yet'].filter(Boolean).join(' · ')
              : 'Reading what the app saved for this course…'}
          </p>
        </div>
      </section>

      <div className="course-tabs" role="tablist" aria-label={`${course.name} pages`}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            id={`course-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls="course-tabpanel"
            tabIndex={tab === t.id ? 0 : -1}
            className={`course-tab ${tab === t.id ? 'is-active' : ''}`}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => move(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id="course-tabpanel" role="tabpanel" aria-labelledby={`course-tab-${tab}`}>
        {!page ? (
          <p className="af-muted">Reading what the app saved for this course…</p>
        ) : tab === 'overview' ? (
          <CourseOverview
            page={page}
            practiseIsMain={!adding}
            onPractise={(examId) => onOpen('session', examId)}
            onGuide={(examId) => onOpen('guide', examId)}
            more={<CourseMore course={course} overview={overview} onOverview={onOverview} mission={mission} setMission={setMission} busy={busy} onOpen={onOpen} adding={adding} setAdding={setAdding} />}
          />
        ) : (
          <CourseGrades grades={page.grades} />
        )}
      </div>
    </div>
  )
}
