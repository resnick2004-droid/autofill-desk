/**
 * An exam's card and the form to add one (moved from the Study tab into Courses, UI v2).
 */
import { useState } from 'react'
import type { StudyExamInput, StudyExamView } from '@copilot/shared'
import { Pill } from '../../components/UiPrimitives'
import { EXAM_SOURCE_WORDS, countdownWords, examWhenWords, minutesWords, weightWords } from '../../study-words'

export function ExamCard({ exam, onOpen, onDismiss }: { exam: StudyExamView; onOpen: () => void; onDismiss: () => void }): React.JSX.Element {
  const plan = exam.plan
  const share = plan && plan.totalMinutes > 0 ? Math.min(100, Math.round((plan.doneMinutes / plan.totalMinutes) * 100)) : 0
  const weight = weightWords(exam)
  return (
    <article className="af-card study-exam">
      <div className="study-exam-top">
        <span className={`study-countdown ${exam.daysLeft <= 3 ? 'is-near' : ''}`}>{countdownWords(exam.daysLeft)}</span>
        {/* The schedule's pill (schedule-model.ts schedulePill): amber, "today" on the day */}
        <Pill tone="due">
          {exam.kind === 'quiz' ? 'Quiz' : 'Exam'}
          {exam.daysLeft === 0 ? ' today' : ''}
        </Pill>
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

export function AddExamForm({ courses, today, onAdd, course: fixedCourse }: { courses: string[]; today: string; onAdd: (input: StudyExamInput) => Promise<void>; course?: string }): React.JSX.Element {
  const [course, setCourse] = useState(fixedCourse ?? courses[0] ?? '')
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
