/**
 * The Study tab (PLAN.md S5), two levels deep and no more:
 *   1. what is ahead: exam countdowns, what to study today, the courses;
 *   2. one exam or course: Plan · Session · Guide & Cheat Sheet (tabs/study/StudyCourse.tsx).
 * Everything shown comes from what the app already read and saved; nothing here opens the portal.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudyExamInput, StudyExamView, StudyOverview } from '@copilot/shared'
import { useHeadingFocus } from '../components/UiPrimitives'
import { StudyCourse } from './study/StudyCourse'
import { BLOCK_WORDS, EXAM_SOURCE_WORDS, countdownWords, examWhenWords, minutesWords, weightWords } from '../study-words'

export interface StudyTabProps {
  /** Changes when the to-do list changed, so exams are looked for again. */
  refreshKey: string
  /** An exam to open straight away (the line in Automate); n makes each request new. */
  focus: { examId: string; n: number } | null
  /** The request was answered (it is not answered again on the next visit). */
  onFocusDone?: () => void
  openAutomate: () => void
  /** The newest overview, for the line Automate shows. */
  onOverview?: (overview: StudyOverview) => void
}

const DAILY_CHOICES = [30, 45, 60, 90, 120, 180]

export function StudyTab({ refreshKey, focus, onFocusDone, openAutomate, onOverview }: StudyTabProps): React.JSX.Element {
  const api = window.studyApi
  const [overview, setOverview] = useState<StudyOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<{ course: string; examId?: string } | null>(null)
  const [adding, setAdding] = useState(false)
  /** Counts the times a course's page was left, so the list's heading takes the keyboard back */
  const [backs, setBacks] = useState(0)
  const heading = useHeadingFocus(backs)

  const take = useCallback(
    (next: StudyOverview): void => {
      setOverview(next)
      setFailed(false)
      onOverview?.(next)
    },
    [onOverview]
  )

  const run = useCallback(
    async (work: () => Promise<StudyOverview>): Promise<StudyOverview | null> => {
      try {
        const next = await work()
        take(next)
        return next
      } catch {
        setFailed(true)
        return null
      }
    },
    [take]
  )

  useEffect(() => {
    if (api) void run(() => api.overview())
  }, [api, run, refreshKey])

  // Only a new request opens an exam, not every refresh of the list
  const handledFocus = useRef(0)
  useEffect(() => {
    if (!focus || !overview || handledFocus.current === focus.n) return
    handledFocus.current = focus.n
    const exam = overview.exams.find((e) => e.id === focus.examId)
    if (exam) setOpen({ course: exam.course, examId: exam.id })
    onFocusDone?.()
  }, [focus, overview, onFocusDone])

  // An exam that is no longer one (dismissed, or gone from the list) closes its page
  useEffect(() => {
    if (open?.examId && overview && !overview.exams.some((e) => e.id === open.examId)) setOpen(null)
  }, [open, overview])

  if (!api) {
    return (
      <div className="dash-page">
        <div className="empty-state">
          <strong>Study is not available in this window.</strong>
        </div>
      </div>
    )
  }

  if (open && overview) {
    const exam = open.examId ? overview.exams.find((e) => e.id === open.examId) : undefined
    return <StudyCourse api={api} course={open.course} exam={exam} today={overview.today} onBack={() => (setOpen(null), setBacks((n) => n + 1))} onOverview={take} />
  }

  const exams = overview?.exams ?? []
  const agenda = overview?.agenda ?? []
  const coursesWithoutExam = (overview?.courses ?? []).filter((c) => !exams.some((e) => e.course === c))

  return (
    <div className="dash-page">
      <header className="dash-page-head">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            Study
          </h1>
          <p>Your exams, a plan counted back from each one, and sessions built from your own course material.</p>
        </div>
        {overview && (
          <label className="study-daily">
            <span>Study time a day</span>
            <select className="af-select af-select--sm" value={overview.dailyMinutes} onChange={(e) => void run(() => api.setDailyMinutes(Number(e.target.value)))}>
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

      {failed && (
        <div className="notice notice--warn" role="alert">
          <span>Study could not be loaded.</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => void run(() => api.overview())}>
            Try again
          </button>
        </div>
      )}
      {overview?.error && (
        <div className="notice notice--warn" role="alert">
          <span>{overview.error}</span>
        </div>
      )}

      {agenda.length > 0 && (
        <section className="section" aria-label="Today">
          <div className="section-head">
            <h2>Today</h2>
            <p>{minutesWords(agenda.filter((a) => !a.block.done).reduce((sum, a) => sum + a.block.minutes, 0))} left</p>
          </div>
          <div className="row-list">
            {agenda.map((a) => (
              <div className="af-row study-block" key={`${a.examId}:${a.block.id}`}>
                <label className="study-block-check">
                  <input type="checkbox" checked={a.block.done} onChange={(e) => void run(() => api.markBlock(a.examId, a.block.id, e.target.checked))} />
                  <span className="study-block-text">
                    <span className={a.block.done ? 'study-done' : ''}>
                      {BLOCK_WORDS[a.block.kind]}
                      {a.block.topics.length > 0 ? `: ${a.block.topics.join(', ')}` : ''}
                    </span>
                    <small>
                      {a.course} · {a.examTitle} · {minutesWords(a.block.minutes)}
                    </small>
                  </span>
                </label>
                <button type="button" className="af-btn af-btn--sm" onClick={() => setOpen({ course: a.course, examId: a.examId })}>
                  Study now
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="section" aria-label="Exams">
        <div className="section-head">
          <h2>Exams</h2>
          <button type="button" className="af-btn af-btn--sm" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
            {adding ? 'Cancel' : 'Add an exam'}
          </button>
        </div>
        {adding && overview && (
          <AddExamForm
            courses={overview.courses}
            today={overview.today}
            onAdd={async (input) => {
              const next = await run(() => api.addExam(input))
              if (next && !next.error) setAdding(false)
            }}
          />
        )}
        {overview && exams.length === 0 && !adding && (
          <div className="empty-state">
            <strong>No exams found yet</strong>
            <p>Exams and quizzes show up here when your to-do list or a syllabus has them. You can also add one yourself.</p>
            <div className="page-actions">
              <button type="button" className="af-btn af-btn--primary" onClick={() => setAdding(true)}>
                Add an exam
              </button>
              <button type="button" className="af-btn" onClick={openAutomate}>
                Check my school in Automate
              </button>
            </div>
          </div>
        )}
        {exams.length > 0 && (
          <div className="study-exams">
            {exams.map((exam) => (
              <ExamCard key={exam.id} exam={exam} onOpen={() => setOpen({ course: exam.course, examId: exam.id })} onDismiss={() => void run(() => api.dismissExam(exam.id))} />
            ))}
          </div>
        )}
      </section>

      {coursesWithoutExam.length > 0 && (
        <section className="section" aria-label="Courses">
          <div className="section-head">
            <h2>Study a course</h2>
            <p>No exam needed.</p>
          </div>
          <div className="row-list">
            {coursesWithoutExam.map((course) => (
              <div className="af-row study-block" key={course}>
                <span className="study-block-text">{course}</span>
                <button type="button" className="af-btn af-btn--sm" onClick={() => setOpen({ course })}>
                  Open
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function ExamCard({ exam, onOpen, onDismiss }: { exam: StudyExamView; onOpen: () => void; onDismiss: () => void }): React.JSX.Element {
  const plan = exam.plan
  const share = plan && plan.totalMinutes > 0 ? Math.min(100, Math.round((plan.doneMinutes / plan.totalMinutes) * 100)) : 0
  const weight = weightWords(exam)
  return (
    <article className="af-card study-exam">
      <div className="study-exam-top">
        <span className={`study-countdown ${exam.daysLeft <= 3 ? 'is-near' : ''}`}>{countdownWords(exam.daysLeft)}</span>
        <span className="chip">{exam.kind === 'quiz' ? 'Quiz' : 'Exam'}</span>
      </div>
      <div>
        <h3 className="study-exam-title">{exam.title}</h3>
        <p className="af-muted">
          {exam.course} · {examWhenWords(exam.at)}
          {weight ? ` · ${weight}` : ''}
        </p>
      </div>
      {plan ? (
        <div className="study-exam-plan">
          <div className="progress-track" role="progressbar" aria-label="Study done" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}>
            <div className="progress-fill" style={{ width: `${share}%` }} />
          </div>
          <small className="af-muted">
            {minutesWords(plan.doneMinutes)} of {minutesWords(plan.totalMinutes)} done
            {plan.short ? ' · not enough days left for everything' : ''}
          </small>
        </div>
      ) : (
        <small className="af-muted">No plan yet: the app has not read this course's material.</small>
      )}
      <div className="study-exam-foot">
        <button type="button" className="af-btn af-btn--primary af-btn--sm" onClick={onOpen}>
          {plan ? 'Open plan' : 'Open'}
        </button>
        <button type="button" className="af-link-btn af-link--muted study-link" onClick={onDismiss} title={EXAM_SOURCE_WORDS[exam.source]}>
          {exam.source === 'manual' ? 'Remove' : 'Not an exam'}
        </button>
      </div>
    </article>
  )
}

function AddExamForm({ courses, today, onAdd }: { courses: string[]; today: string; onAdd: (input: StudyExamInput) => Promise<void> }): React.JSX.Element {
  const [course, setCourse] = useState(courses[0] ?? '')
  const [title, setTitle] = useState('')
  const [day, setDay] = useState('')
  const [time, setTime] = useState('09:00')
  const [percent, setPercent] = useState('')
  const [busy, setBusy] = useState(false)
  const ready = course.trim() !== '' && title.trim() !== '' && day !== ''
  return (
    <form
      className="af-card study-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready || busy) return
        const weightPercent = Number(percent)
        setBusy(true)
        void onAdd({ course: course.trim(), title: title.trim(), at: `${day}T${time || '09:00'}`, ...(percent.trim() && Number.isFinite(weightPercent) ? { weightPercent } : {}) }).finally(() => setBusy(false))
      }}
    >
      <label className="study-field">
        <span>Course</span>
        <input className="af-input" list="study-courses" value={course} onChange={(e) => setCourse(e.target.value)} placeholder="Course name" />
        <datalist id="study-courses">
          {courses.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>
      <label className="study-field">
        <span>Exam</span>
        <input className="af-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Midterm exam" />
      </label>
      <label className="study-field study-field--short">
        <span>Date</span>
        <input className="af-input" type="date" min={today} value={day} onChange={(e) => setDay(e.target.value)} />
      </label>
      <label className="study-field study-field--short">
        <span>Time</span>
        <input className="af-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </label>
      <label className="study-field study-field--short">
        <span>% of grade (if you know it)</span>
        <input className="af-input" inputMode="numeric" value={percent} onChange={(e) => setPercent(e.target.value.replace(/[^\d.]/g, '').slice(0, 5))} placeholder="25" />
      </label>
      <div className="study-form-foot">
        <button type="submit" className="af-btn af-btn--primary" disabled={!ready || busy}>
          {busy ? 'Adding…' : 'Add exam'}
        </button>
      </div>
    </form>
  )
}
