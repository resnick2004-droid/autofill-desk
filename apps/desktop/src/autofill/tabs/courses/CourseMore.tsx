/**
 * The rest of a course's Overview, folded away so the page keeps to one main button: every test and quiz
 * found for the course (to add one, open a plan or dismiss it) and how far the app goes on the course's tasks.
 */
import type React from 'react'
import { PORTAL_COMPLETION_MODES, isTaskFinished, type PortalCompletionMode, type PortalMissionPlan, type StudyOverview } from '@copilot/shared'
import { scheduleKeyOf, type ScheduleCourse } from '../../schedule-model'
import { laneOf } from '../../today-model'
import { BentoCard, Button } from '../../components/UiPrimitives'
import type { CourseView } from '../study/StudyCourse'
import { AddExamForm, ExamCard } from '../study/ExamPieces'

export interface CourseMoreProps {
  course: ScheduleCourse
  overview: StudyOverview | null
  onOverview: (o: StudyOverview) => void
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  busy: boolean
  onOpen: (view: CourseView, examId?: string) => void
  /** The Add a test form is open (the page keeps one main button: the form's own). */
  adding: boolean
  setAdding: (v: boolean) => void
}

export function CourseMore({ course, overview, onOverview, setMission, busy, onOpen, adding, setAdding }: CourseMoreProps): React.JSX.Element {
  const study = window.studyApi
  const exams = (overview?.exams ?? []).filter((e) => scheduleKeyOf(e.course) === course.key)

  // The per-course override: this course's open tasks the app fills
  const fillable = course.entries.flatMap((e) => (!e.done && e.kind !== 'study' && e.task && laneOf(e.task) === 'fillable' && e.task.url && !isTaskFinished(e.task) ? [e.task] : []))
  const modes = new Set(fillable.map((t) => t.completionMode))
  const currentMode = modes.size === 1 ? [...modes][0] : ''
  const setMode = (mode: PortalCompletionMode): void => {
    const api = window.autofillApi
    if (!api || fillable.length === 0) return
    void api.bulkUpdateMissionItems(fillable.map((t) => t.id), { completionMode: mode }).then(setMission)
  }

  const run = async (work: () => Promise<StudyOverview>): Promise<StudyOverview | null> => {
    try {
      const next = await work()
      onOverview(next)
      return next
    } catch {
      return null
    }
  }

  return (
    <BentoCard className="course-more">
      <details className="more-ways">
        <summary>All tests and quizzes ({exams.length})</summary>
        <div className="more-ways-body">
          {study && overview && (
            <Button variant="quiet" small aria-expanded={adding} onClick={() => setAdding(!adding)}>
              {adding ? 'Cancel' : 'Add a test'}
            </Button>
          )}
          {adding && study && overview && (
            <AddExamForm
              courses={overview.courses}
              course={course.name}
              today={overview.today}
              onAdd={async (input) => {
                const next = await run(() => study.addExam(input))
                if (next && !next.error) setAdding(false)
              }}
            />
          )}
          {exams.length === 0 && !adding ? (
            <p className="af-muted">No tests found for this course yet.</p>
          ) : (
            <div className="course-exams">
              {exams.map((exam) => (
                <ExamCard key={exam.id} exam={exam} onOpen={() => onOpen('plan', exam.id)} onDismiss={() => study && void run(() => study.dismissExam(exam.id))} />
              ))}
            </div>
          )}
        </div>
      </details>
      <details className="more-ways">
        <summary>How far the app goes on this course</summary>
        <div className="more-ways-body">
          <p className="af-muted">New tasks start with your default from Settings. This sets the tasks on your list now.</p>
          {fillable.length === 0 ? (
            <p className="af-muted">No open tasks here that the app fills.</p>
          ) : (
            <div className="course-modes" role="radiogroup" aria-label={`How far the app goes on ${course.name}`}>
              {PORTAL_COMPLETION_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  role="radio"
                  aria-checked={currentMode === m.value}
                  className={`course-mode ${currentMode === m.value ? 'is-active' : ''}`}
                  disabled={busy}
                  title={m.description}
                  onClick={() => setMode(m.value)}
                >
                  <strong>{m.label}</strong>
                  <small>{m.description}</small>
                </button>
              ))}
              {!currentMode && <p className="af-muted">Mixed: the tasks are set differently. Pick one to set them all.</p>}
            </div>
          )}
        </div>
      </details>
    </BentoCard>
  )
}
