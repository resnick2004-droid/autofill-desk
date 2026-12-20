/**
 * Study: one page for studying. A chip for each upcoming test (days left), how ready the student is
 * and the two ways to practise, the course's units and ideas, today's plan, the grades read back and
 * outside sources. Practice and the cheat sheet open in place and return here. The practice itself is
 * on the Course Model (NOT-6); the look follows docs/product/ux-rules.md.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { StudyBlockView, StudyCourseView, StudyExamView, StudyOverview, StudyPracticeCourseView } from '@copilot/shared'
import { BentoCard, PageHeader, Pill } from '../components/UiPrimitives'
import { countdownWords } from '../study-words'
import { FULL_TEST_SIZE, QUICK_MINUTES, QUICK_SIZE, readinessPercent, streakWords, unitRows } from './study/practice-model'
import { StudyGuide } from './study/StudyGuide'
import { StudyPractice, type PracticeSitting } from './study/StudyPractice'
import { GradesCard, OutsideCard, TodayPlan, UnitList } from './study/StudyUnits'

export interface StudyFocus {
  examId?: string
  course?: string
  n: number
}

/** How often the page asks again while outside sources are being looked up. */
const OUTSIDE_POLL_MS = 6000

type Mode = 'home' | 'practice' | 'guide'

/** What one chip stands for: a test, or (with no tests) a course. */
interface Pick {
  key: string
  course: string
  exam?: StudyExamView
}

export function StudyHomeTab({ overview, onOverview, focus, openCourse }: { overview: StudyOverview | null; onOverview: (o: StudyOverview) => void; focus: StudyFocus | null; openCourse: (course: string) => void }): React.JSX.Element {
  const api = window.studyApi
  const picks: Pick[] = useMemo(() => {
    if (!overview) return []
    const tests = overview.exams.filter((e) => e.daysLeft >= 0).map((e) => ({ key: e.id, course: e.course, exam: e }))
    return tests.length > 0 ? tests : overview.courses.map((c) => ({ key: `course:${c}`, course: c }))
  }, [overview])
  const [chosen, setChosen] = useState<string | null>(null)
  const pick = picks.find((p) => p.key === chosen) ?? picks.find((p) => p.key === focus?.examId) ?? picks[0]
  const [practice, setPractice] = useState<StudyPracticeCourseView | null>(null)
  const [mode, setMode] = useState<Mode>('home')
  const [sitting, setSitting] = useState<PracticeSitting | null>(null)
  const [info, setInfo] = useState<StudyCourseView | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')

  useEffect(() => {
    if (focus?.examId) {
      setChosen(focus.examId)
      setMode('home')
    }
  }, [focus])

  const course = pick?.course
  const load = useCallback(async (): Promise<void> => {
    if (!api || !course) return
    try {
      setPractice(await api.practice({ course }))
    } catch {
      setPractice(null)
    }
  }, [api, course])
  useEffect(() => {
    setPractice(null)
    void load()
  }, [load])
  // While outside sources are being looked up, ask again until the look-up ends
  const looking = practice?.outsideLooking === true
  useEffect(() => {
    if (!looking) return
    const timer = setTimeout(() => void load(), OUTSIDE_POLL_MS)
    return () => clearTimeout(timer)
  }, [looking, practice, load])

  const rows = useMemo(() => (practice ? unitRows(practice, pick?.exam ? practice.examUnits?.[pick.exam.id] : undefined) : []), [practice, pick])
  const ready = readinessPercent(rows)

  const begin = async (size: number, unitId?: string): Promise<void> => {
    if (!api || !pick) return
    setBusy(true)
    setFailed('')
    try {
      const quiz = await api.practiceQuiz({ course: pick.course, ...(unitId ? { unitId } : pick.exam ? { examId: pick.exam.id } : {}), size })
      setSitting({ quiz, course: pick.course })
      setMode('practice')
    } catch {
      setFailed('Practice could not be built. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const leavePractice = (): void => {
    setMode('home')
    setSitting(null)
    void load()
    void api?.overview().then(onOverview, () => undefined)
  }

  const openGuide = async (): Promise<void> => {
    if (!api || !pick) return
    try {
      setInfo(await api.course(pick.course))
      setMode('guide')
    } catch {
      setFailed('The cheat sheet could not be opened. Try again.')
    }
  }

  const mark = (block: StudyBlockView, done: boolean): void => {
    if (!api || !pick?.exam) return
    void api.markBlock(pick.exam.id, block.id, done).then(onOverview, () => setFailed('That change was not saved.'))
  }

  if (!api) return <div className="dash-page v2-page study-home-page">{null}</div>

  if (mode === 'practice' && sitting) {
    return (
      <div className="dash-page v2-page study-home-page study-practice-page">
        <StudyPractice api={api} sitting={sitting} onExit={leavePractice} />
      </div>
    )
  }

  if (mode === 'guide' && pick && info) {
    return (
      <div className="dash-page v2-page study-home-page">
        <PageHeader
          title="Cheat sheet"
          subtitle={pick.exam ? pick.exam.title : pick.course}
          actions={
            <button type="button" className="af-btn af-btn--secondary" onClick={() => setMode('home')}>
              Back to Study
            </button>
          }
        />
        <StudyGuide api={api} course={pick.course} exam={pick.exam} info={info} onCourse={setInfo} />
      </div>
    )
  }

  const habit = overview?.habit
  return (
    <div className="dash-page v2-page study-home-page">
      <PageHeader
        title="Study"
        subtitle="Short practice from your own course materials, before each test."
        actions={
          habit && (
            <div className="study-habit">
              <Pill tone="study">{streakWords(habit.streakDays)}</Pill>
              <span className="study-habit-goal">
                <span className="practice-bar practice-bar--small" role="progressbar" aria-label="Minutes toward today’s goal" aria-valuemin={0} aria-valuemax={habit.goalMinutes} aria-valuenow={habit.minutesToday}>
                  <span style={{ width: `${Math.round(Math.min(1, habit.goalMinutes > 0 ? habit.minutesToday / habit.goalMinutes : 0) * 100)}%` }} />
                </span>
                <small>
                  {habit.minutesToday} of {habit.goalMinutes} min today
                </small>
              </span>
            </div>
          )
        }
      />
      {failed && (
        <div className="notice notice--warn" role="alert">
          <span>{failed}</span>
        </div>
      )}

      {picks.length === 0 ? (
        <BentoCard>
          <div className="empty-state">
            <strong>Nothing to study for yet</strong>
            <p>When a test shows up in your courses, it appears here with a practice set. You can also add one under Courses.</p>
            <button type="button" className="af-btn" onClick={() => openCourse('')}>
              Open Courses
            </button>
          </div>
        </BentoCard>
      ) : (
        <>
          <div className="study-chips" role="group" aria-label="Choose a test">
            {picks.map((p) => (
              <button key={p.key} type="button" className={`study-chip ${p.key === pick?.key ? 'is-picked' : ''}`} aria-pressed={p.key === pick?.key} onClick={() => setChosen(p.key)}>
                <strong>{p.exam ? p.exam.title : p.course}</strong>
                <small>{p.exam ? `${countdownWords(p.exam.daysLeft)} · ${p.course}` : 'Whole course'}</small>
              </button>
            ))}
          </div>

          <div className="home-grid">
            <div className="home-main">
              <BentoCard className="study-ready" label="Readiness">
                <div className="study-ready-row">
                  <div className="study-ready-main">
                    <p className="study-ready-label">{pick?.exam ? `Ready for ${pick.exam.title}` : 'Ready for this course'}</p>
                    <p className="study-ready-pct">{practice ? `${ready}%` : '…'}</p>
                    <div className="practice-bar" role="progressbar" aria-label="Readiness" aria-valuemin={0} aria-valuemax={100} aria-valuenow={ready}>
                      <span style={{ width: `${ready}%` }} />
                    </div>
                  </div>
                  <div className="study-ready-actions">
                    <button type="button" className="af-btn af-btn--primary" disabled={busy || !practice || rows.length === 0} onClick={() => void begin(QUICK_SIZE)}>
                      Practise · about {QUICK_MINUTES} minutes
                    </button>
                    <button type="button" className="af-btn af-btn--secondary" disabled={busy || !practice || rows.length === 0} onClick={() => void begin(FULL_TEST_SIZE)}>
                      Full practice test
                    </button>
                    <button type="button" className="af-btn af-btn--quiet" onClick={() => void openGuide()}>
                      Cheat sheet
                    </button>
                  </div>
                </div>
              </BentoCard>

              {practice && rows.length === 0 ? (
                <BentoCard>
                  <div className="empty-state">
                    <strong>Nothing to practise from yet</strong>
                    <p>The app reads a course’s material the first time it works on one of that course’s assignments. After that, practice is built from it here.</p>
                  </div>
                </BentoCard>
              ) : (
                practice && <UnitList rows={rows} busy={busy} onPractise={(unitId) => void begin(QUICK_SIZE, unitId)} />
              )}
            </div>
            <div className="home-side">
              {pick?.exam?.plan && overview && <TodayPlan exam={pick.exam} today={overview.today} onMark={mark} />}
              <GradesCard grades={practice?.grades ?? []} />
              <OutsideCard sources={practice?.outside ?? []} looking={practice?.outsideLooking === true} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
