/**
 * One exam or one course in Study (PLAN.md S5, second level): Plan · Session · Guide & Cheat Sheet.
 * A course opened without an exam has no plan, so it starts on its session.
 */
import { useCallback, useEffect, useState } from 'react'
import type { StudyBlockView, StudyBridgeApi, StudyCourseView, StudyExamView, StudyOverview } from '@copilot/shared'
import { Segmented, useHeadingFocus } from '../../components/UiPrimitives'
import { BLOCK_WORDS, COURSE_TYPE_WORDS, LEVEL_CHIP, LEVEL_WORDS, WHY_WORDS, countdownWords, dayWords, examWhenWords, minutesWords, weightWords } from '../../study-words'
import { StudyGuide } from './StudyGuide'
import { StudySession } from './StudySession'

export type CourseView = 'plan' | 'session' | 'guide'

export interface StudyCourseProps {
  api: StudyBridgeApi
  course: string
  exam: StudyExamView | undefined
  today: string
  onBack: () => void
  onOverview: (overview: StudyOverview) => void
  /** The page to open on (Start on a study block opens its session); by default the plan when there is one. */
  initialView?: CourseView
  /** Where the back link goes, in its words. */
  backLabel?: string
}

export function StudyCourse({ api, course, exam, today, onBack, onOverview, initialView, backLabel = 'Study' }: StudyCourseProps): React.JSX.Element {
  const [view, setView] = useState<CourseView>(initialView === 'plan' && !exam?.plan ? 'session' : (initialView ?? (exam?.plan ? 'plan' : 'session')))
  const [info, setInfo] = useState<StudyCourseView | null>(null)
  const [failed, setFailed] = useState(false)
  const heading = useHeadingFocus()

  const load = useCallback(async (): Promise<void> => {
    try {
      setInfo(await api.course(course))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [api, course])

  useEffect(() => {
    void load()
  }, [load])

  const markBlock = async (block: StudyBlockView, done: boolean): Promise<void> => {
    if (!exam) return
    try {
      onOverview(await api.markBlock(exam.id, block.id, done))
    } catch {
      setFailed(true)
    }
  }

  const weight = exam ? weightWords(exam) : ''
  const views: Array<{ value: CourseView; label: string }> = [...(exam?.plan ? [{ value: 'plan' as const, label: 'Plan' }] : []), { value: 'session', label: 'Session' }, { value: 'guide', label: 'Guide & Cheat Sheet' }]

  return (
    <div className="dash-page">
      <header className="dash-page-head">
        <div>
          <button type="button" className="af-link-btn page-back" onClick={onBack}>
            ← {backLabel}
          </button>
          <h1 ref={heading} tabIndex={-1}>
            {exam ? exam.title : course}
          </h1>
          <p>
            {exam ? `${course} · ${countdownWords(exam.daysLeft)} · ${examWhenWords(exam.at)}${weight ? ` · ${weight}` : ''}` : info ? COURSE_TYPE_WORDS[info.courseType] : ''}
          </p>
        </div>
        <Segmented<CourseView> label="What to show" value={view} onChange={setView} options={views} />
      </header>

      {failed && (
        <div className="notice notice--warn" role="alert">
          <span>This course could not be loaded.</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {view === 'plan' && exam?.plan && <PlanPanel exam={exam} today={today} onMark={markBlock} onStudy={() => setView('session')} />}

      {view === 'session' &&
        (info ? (
          info.ready ? (
            <StudySession api={api} course={course} exam={exam} info={info} onCourse={setInfo} onShowGuide={() => setView('guide')} topics={<TopicSummary info={info} />} />
          ) : (
            <NotReadYet notes={info.notes.length} onNotes={() => setView('guide')} />
          )
        ) : (
          !failed && <p className="af-muted">Reading what the app saved for this course…</p>
        ))}

      {view === 'guide' && info && <StudyGuide api={api} course={course} exam={exam} info={info} onCourse={setInfo} />}
    </div>
  )
}

function NotReadYet({ notes, onNotes }: { notes: number; onNotes: () => void }): React.JSX.Element {
  return (
    <div className="empty-state">
      <strong>Nothing to study from yet</strong>
      <p>The app reads a course's material the first time it works on one of that course's assignments in Automate. After that, sessions and the cheat sheet are built from it here.</p>
      <button type="button" className="af-btn" onClick={onNotes}>
        {notes > 0 ? 'See my notes' : 'Write a note for this course'}
      </button>
    </div>
  )
}

function TopicSummary({ info }: { info: StudyCourseView }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const shown = all ? info.topics : info.topics.slice(0, 5)
  return (
    <section className="section" aria-label="Topics">
      <div className="section-head">
        <div>
          <h2>What to study next</h2>
          <p>
            {info.summary.solid} solid · {info.summary.shaky} need work · {info.summary.unseen} not studied yet
          </p>
        </div>
      </div>
      <div className="row-list">
        {shown.map((t) => (
          <div className="af-row study-block" key={t.id}>
            <span className="study-block-text">
              <span>{t.title}</span>
              <small>{WHY_WORDS[t.why]}</small>
            </span>
            <span className={LEVEL_CHIP[t.level]}>{LEVEL_WORDS[t.level]}</span>
          </div>
        ))}
      </div>
      {info.topics.length > 5 && (
        <button type="button" className="af-link-btn study-link" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${info.topics.length} topics`}
        </button>
      )}
    </section>
  )
}

function PlanPanel({ exam, today, onMark, onStudy }: { exam: StudyExamView; today: string; onMark: (block: StudyBlockView, done: boolean) => Promise<void>; onStudy: () => void }): React.JSX.Element | null {
  const plan = exam.plan
  if (!plan) return null
  const days = [...new Set(plan.blocks.map((b) => b.day))].sort()
  return (
    <section className="section" aria-label="Plan">
      <div className="section-head">
        <div>
          <h2>Day by day</h2>
          <p>
            {minutesWords(plan.doneMinutes)} of {minutesWords(plan.totalMinutes)} done. A day you miss moves onto the days left.
          </p>
        </div>
        <button type="button" className="af-btn af-btn--primary" onClick={onStudy}>
          Study now
        </button>
      </div>
      {plan.short && (
        <div className="notice notice--warn">
          <span>There are not enough days left for everything. What does not fit is left to the final review.</span>
        </div>
      )}
      {days.length === 0 && <p className="af-muted">Nothing is planned yet.</p>}
      {days.map((day) => (
        <div className="study-day" key={day}>
          <h3 className={`study-day-head ${day === today ? 'is-today' : ''}`}>{dayWords(day, today)}</h3>
          <div className="row-list">
            {plan.blocks
              .filter((b) => b.day === day)
              .map((b) => (
                <label className="af-row study-block study-block-check" key={b.id}>
                  <input type="checkbox" checked={b.done} onChange={(e) => void onMark(b, e.target.checked)} />
                  <span className="study-block-text">
                    <span className={b.done ? 'study-done' : ''}>
                      {BLOCK_WORDS[b.kind]}
                      {b.topics.length > 0 ? `: ${b.topics.join(', ')}` : ''}
                    </span>
                    <small>
                      {minutesWords(b.minutes)}
                      {b.movedFrom ? ` · moved from ${dayWords(b.movedFrom, today)}` : ''}
                      {!b.done && b.day < today ? ' · missed' : ''}
                    </small>
                  </span>
                </label>
              ))}
          </div>
        </div>
      ))}
    </section>
  )
}
