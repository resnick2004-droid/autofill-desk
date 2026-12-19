/**
 * One course in Courses (UI v2): its progress, its modules with how well each is known, its
 * upcoming work (completed work folded away), its exams and a per-course autopilot override.
 * Work and exams come from the one schedule; topics from Study's course view. A study session,
 * an exam's plan or the guide open on StudyCourse (onOpen).
 */
import { useEffect, useState } from 'react'
import type React from 'react'
import {
  PORTAL_COMPLETION_MODES,
  isTaskFinished,
  type PortalCompletionMode,
  type PortalMissionPlan,
  type StudyCourseView,
  type StudyOverview
} from '@copilot/shared'
import { schedulePill, scheduleKeyOf, type ScheduleCourse, type ScheduleEntry } from '../../schedule-model'
import { entryTime } from '../../calendar-model'
import { laneOf, plainDue } from '../../today-model'
import { COURSE_TYPE_WORDS, LEVEL_WORDS, countdownWords } from '../../study-words'
import { BentoCard, MasteryBar, Pill, ProgressRing } from '../../components/UiPrimitives'
import { useTaskStarter } from '../../components/TaskStarter'
import type { CourseView } from '../study/StudyCourse'
import { AddExamForm, ExamCard } from '../study/ExamPieces'

export interface CourseHomeProps {
  course: ScheduleCourse
  overview: StudyOverview | null
  onOverview: (o: StudyOverview) => void
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  submitOff: boolean
  /** A run or a check is on. */
  busy: boolean
  onOpen: (view: CourseView, examId?: string) => void
}

const TOPICS_SHOWN = 6

export function CourseHome({ course, overview, onOverview, mission, setMission, submitOff, busy, onOpen }: CourseHomeProps): React.JSX.Element {
  const study = window.studyApi
  const starter = useTaskStarter(submitOff)
  const [info, setInfo] = useState<StudyCourseView | null>(null)
  const [allTopics, setAllTopics] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    let live = true
    setInfo(null)
    if (study) void study.course(course.name).then((v) => live && setInfo(v), () => undefined)
    return () => {
      live = false
    }
  }, [study, course.name])

  const work = course.entries.filter((e) => e.kind !== 'study')
  const open = work.filter((e) => !e.done)
  const done = work.filter((e) => e.done)
  const exams = (overview?.exams ?? []).filter((e) => scheduleKeyOf(e.course) === course.key)
  const nextExam = exams[0]
  const progress = work.length > 0 ? done.length / work.length : info && info.topics.length > 0 ? info.summary.solid / info.topics.length : 0

  // The per-course override: this course's open tasks the app fills
  const fillable = open.flatMap((e) => (e.task && laneOf(e.task) === 'fillable' && e.task.url && !isTaskFinished(e.task) ? [e.task] : []))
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
    <div className="course-grid">
      {starter.confirm && <div className="course-span">{starter.confirm}</div>}

      <section className="bento-card course-hero course-span" aria-label={course.name}>
        <ProgressRing value={progress} size={64} label={work.length > 0 ? 'Work done' : 'Topics solid'} />
        <div className="course-hero-text">
          <h2>
            <span className="course-dot" style={{ background: course.color }} />
            {course.name}
          </h2>
          <p className="af-muted">
            {[
              `${open.length} open`,
              course.overdue ? `${course.overdue} overdue` : '',
              `${done.length} done`,
              nextExam ? `${nextExam.kind === 'quiz' ? 'Quiz' : 'Exam'} ${countdownWords(nextExam.daysLeft).toLowerCase()}` : '',
              info ? COURSE_TYPE_WORDS[info.courseType] : ''
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="course-hero-actions">
          <button type="button" className="af-btn af-btn--go" onClick={() => onOpen('session', nextExam?.id)}>
            Start a study session
          </button>
          <button type="button" className="af-btn" onClick={() => onOpen('guide', nextExam?.id)}>
            Guide & Cheat Sheet
          </button>
        </div>
      </section>

      <BentoCard
        title="Modules & mastery"
        subtitle={info?.ready ? `${info.summary.solid} solid · ${info.summary.shaky} need work · ${info.summary.unseen} not studied yet` : undefined}
      >
        {!info ? (
          <p className="af-muted">Reading what the app saved for this course…</p>
        ) : !info.ready || info.topics.length === 0 ? (
          <p className="af-muted bento-empty">The app reads a course’s material the first time it works on one of its assignments. Its modules show up here after that.</p>
        ) : (
          <>
            <div className="bento-list">
              {(allTopics ? info.topics : info.topics.slice(0, TOPICS_SHOWN)).map((t) => (
                <div key={t.id} className="mastery-row">
                  <span className="mastery-name" title={t.title}>
                    {t.title}
                  </span>
                  <MasteryBar level={t.level} />
                  <span className="mastery-word">{LEVEL_WORDS[t.level]}</span>
                </div>
              ))}
            </div>
            {info.topics.length > TOPICS_SHOWN && (
              <button type="button" className="af-link-btn" onClick={() => setAllTopics((v) => !v)}>
                {allTopics ? 'Show fewer' : `Show all ${info.topics.length}`}
              </button>
            )}
          </>
        )}
      </BentoCard>

      <BentoCard title="Upcoming work" subtitle={open.length === 0 ? 'Nothing open in this course.' : undefined}>
        <div className="bento-list">
          {open.map((e) => (
            <WorkRow key={e.key} entry={e} busy={busy || starter.asking} missionStatus={mission?.status} onStart={() => e.task && starter.start(e.task)} />
          ))}
        </div>
        {done.length > 0 && (
          <>
            <button type="button" className="af-link-btn" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              {showDone ? 'Hide completed' : `Show completed (${done.length})`}
            </button>
            {showDone && (
              <div className="bento-list">
                {done.map((e) => (
                  <WorkRow key={e.key} entry={e} busy missionStatus={mission?.status} />
                ))}
              </div>
            )}
          </>
        )}
      </BentoCard>

      <BentoCard
        title="Exams & quizzes"
        action={
          study && overview ? (
            <button type="button" className="af-btn af-btn--sm" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              {adding ? 'Cancel' : 'Add an exam'}
            </button>
          ) : undefined
        }
      >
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
          <p className="af-muted bento-empty">No exams found for this course yet.</p>
        ) : (
          <div className="course-exams">
            {exams.map((exam) => (
              <ExamCard key={exam.id} exam={exam} onOpen={() => onOpen('plan', exam.id)} onDismiss={() => study && void run(() => study.dismissExam(exam.id))} />
            ))}
          </div>
        )}
      </BentoCard>

      <BentoCard title="Autopilot for this course" subtitle="How far the app goes on this course’s tasks on your list now. New tasks start with your default from Settings.">
        {fillable.length === 0 ? (
          <p className="af-muted bento-empty">No open tasks here that the app fills.</p>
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
      </BentoCard>
    </div>
  )
}

function WorkRow({ entry: e, busy, missionStatus, onStart }: { entry: ScheduleEntry; busy: boolean; missionStatus?: PortalMissionPlan['status']; onStart?: () => void }): React.JSX.Element {
  const pill = schedulePill(e)
  const task = e.task
  const runnable = Boolean(onStart && task?.url && task.bucket === 'task' && !isTaskFinished(task) && task.status !== 'running')
  const when = task ? plainDue(task, new Date()) : entryTime(e) || (e.exam ? countdownWords(e.exam.daysLeft) : '')
  return (
    <div className={`bento-row ${e.done ? 'is-done' : ''}`}>
      <span className="bento-row-text">
        <strong>{e.title}</strong>
        <small>
          {when}
          {missionStatus === 'running' && task?.status === 'running' ? ' · working on it now' : ''}
        </small>
      </span>
      {pill && <Pill tone={pill.tone}>{pill.label}</Pill>}
      {runnable && (
        <button type="button" className="af-btn af-btn--sm af-btn--go" disabled={busy} onClick={onStart}>
          Start
        </button>
      )}
    </div>
  )
}
