/**
 * Study: today's study plan and the exams and quizzes ahead, each with the way into its course's
 * plan. The practice itself (Start on a block) opens in Courses until Study gets its own practice
 * page. Read from the one schedule, like Today.
 */
import type React from 'react'
import type { StudyOverview } from '@copilot/shared'
import { countdownWords } from '../study-words'
import type { ScheduleEntry, UnifiedSchedule } from '../schedule-model'
import { BentoCard, PageHeader, Pill } from '../components/UiPrimitives'
import { ActiveCoursesCard, StudyPlanCard } from './HomeTab'

export function StudyHomeTab({
  schedule,
  onOverview,
  openStudy,
  openCourse
}: {
  schedule: UnifiedSchedule
  onOverview: (overview: StudyOverview) => void
  openStudy: (entry: ScheduleEntry) => void
  openCourse: (course: string) => void
}): React.JSX.Element {
  const ahead = schedule.entries.filter((e) => (e.kind === 'exam' || e.kind === 'quiz') && !e.done && e.urgency !== 'past').slice(0, 6)
  return (
    <div className="dash-page v2-page study-home-page">
      <PageHeader title="Study" subtitle="Short sessions from your own course materials, before each exam." />
      <div className="home-grid">
        <div className="home-main">
          <StudyPlanCard schedule={schedule} onOverview={onOverview} openStudy={openStudy} openCourses={() => openCourse('')} />
          <BentoCard title="Exams and quizzes ahead">
            {ahead.length === 0 ? (
              <p className="bento-empty af-muted">Nothing scheduled. Add an exam in Courses and a plan appears here.</p>
            ) : (
              <div className="bento-list">
                {ahead.map((e) => (
                  <button key={e.key} type="button" className="bento-row bento-row--link" onClick={() => openCourse(e.course)}>
                    <span className="course-dot" style={{ background: e.courseColor }} />
                    <span className="bento-row-text">
                      <strong>{e.title}</strong>
                      <small>
                        {e.course}
                        {e.exam ? ` · ${countdownWords(e.exam.daysLeft)}` : ''}
                      </small>
                    </span>
                    <Pill tone={e.kind === 'exam' ? 'due' : 'neutral'}>{e.kind === 'exam' ? 'Exam' : 'Quiz'}</Pill>
                  </button>
                ))}
              </div>
            )}
          </BentoCard>
        </div>
        <div className="home-side">
          <ActiveCoursesCard schedule={schedule} openCourse={openCourse} />
        </div>
      </div>
    </div>
  )
}
