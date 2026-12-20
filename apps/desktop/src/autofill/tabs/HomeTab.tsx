/**
 * Today: a greeting, one Up next card, a short Homework list, a Study card with readiness and
 * Practise, the daily goal and streak, and announcements. The one main button is Up next's; the
 * list's buttons and Practise are quiet (docs/product/ux-rules.md).
 */
import { useEffect, useMemo, useState } from 'react'
import type React from 'react'
import type { PortalMissionItem, StudyExamView, StudyOverview } from '@copilot/shared'
import { relativeTime } from '../today-model'
import { countdownWords, minutesWords } from '../study-words'
import { BentoCard, Pill } from '../components/UiPrimitives'
import { Announcements } from '../homework/Announcements'
import { HomeworkRows } from '../homework/HomeworkRows'
import { homeworkTabsOf } from '../homework/homework-model'
import { isMissionRunningOf, PageNotices, UndoToast, useNow } from '../homework/PageNotices'
import type { TaskListProps } from '../homework/task-list-props'
import { announcementsOf, greetingOf, todayListOf, upNextOf, type UpNext } from '../homework/today-page-model'
import { useMissionActions } from '../homework/use-mission-actions'
import { useTaskRunner } from '../homework/use-task-runner'
import { readinessPercent, streakWords, unitRows } from './study/practice-model'

export interface HomeTabProps extends TaskListProps {
  overview: StudyOverview | null
  scheduleKinds: ReadonlyMap<string, 'exam' | 'quiz'>
  /** The Homework page; with a task, that task's panel (or its Check page) */
  openHomework: (focus?: { id: string; check: boolean }) => void
  /** The Study page on a test */
  openStudy: (examId?: string, course?: string) => void
  /** Practice for work only the student can do: its test on the Study page */
  openPractice: (item: PortalMissionItem) => void
}

/** How ready the student is for a test: the share of its ideas they should recall now (study practice view) */
function useReadiness(exam: StudyExamView | undefined): number | null {
  const [ready, setReady] = useState<number | null>(null)
  const course = exam?.course
  const examId = exam?.id
  useEffect(() => {
    const api = window.studyApi
    setReady(null)
    if (!api || !course) return
    let live = true
    void api.practice({ course }).then(
      (view) => live && setReady(readinessPercent(unitRows(view, view.examUnits?.[examId ?? '']))),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [course, examId])
  return ready
}

export function HomeTab(props: HomeTabProps): React.JSX.Element {
  const { state, mission, overview, scheduleKinds, noKey, running, portalScanning, busy, fillShortcutText, openSettings, openHomework, openStudy, openPractice, classCandidates } = props
  const api = window.autofillApi!
  const actions = useMissionActions(props)
  const runner = useTaskRunner(state.submitOff)
  const isMissionRunning = isMissionRunningOf(props)
  const checking = portalScanning || mission?.status === 'scanning'
  const now = useNow(props.progress.active || checking || isMissionRunning)
  const nowDate = new Date(now)
  const items = mission?.items ?? []
  const tabs = useMemo(() => homeworkTabsOf(items), [items])
  const next = upNextOf(items, nowDate, overview, scheduleKinds)
  const listed = todayListOf(items, nowDate, next && 'item' in next ? next.item.id : null)
  const announcements = announcementsOf(items)
  const lockStart = isMissionRunning || running || portalScanning || noKey || runner.asking
  const knowsClasses = state.courseMap.length > 0
  const appBrowser = state.browserTransport === 'app-browser'
  const connected = !appBrowser || Boolean(state.portalHomeUrl) || knowsClasses
  const checkDisabled = checking || running || noKey
  const exam = overview?.exams.filter((e) => e.daysLeft >= 0).sort((a, b) => a.at.localeCompare(b.at))[0]
  const readiness = useReadiness(exam)
  const habit = overview?.habit

  const summary = !mission
    ? checking
      ? 'Checking your school portal for work…'
      : connected
        ? 'Not checked yet'
        : 'Your school isn’t connected yet'
    : `${tabs.list.length + tabs.ready.length} to do${tabs.ready.length > 0 ? ` · ${tabs.ready.length} ready to check` : ''} · checked ${relativeTime(mission.scannedAt, now)}`

  const act = (n: UpNext): void => {
    if (n.kind === 'study') openStudy(n.examId)
    else if (n.kind === 'check') openHomework({ id: n.item.id, check: true })
    else if (n.action === 'practice') openPractice(n.item)
    else runner.startOne(n.item)
  }

  const nothing = ((): React.JSX.Element => {
    if (noKey && !mission) {
      return (
        <>
          <strong>Set up the app’s engine first</strong>
          <p>The engine reads your school portal and writes your answers. Once it is set up, check for new work here.</p>
          <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('advanced')}>Set up engine</button>
        </>
      )
    }
    if (!mission && !connected) {
      return (
        <>
          <strong>Connect your school</strong>
          <p>Add your school portal’s address and sign in once, and AutoFill Desk lists everything due.</p>
          <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('school')}>Connect your school</button>
        </>
      )
    }
    if (!mission) {
      return (
        <>
          <strong>Not checked yet</strong>
          <p>The app looks through your classes and lists everything due, soonest first.</p>
          <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void actions.checkForWork()}>
            {checking ? 'Checking…' : 'Check for new work'}
          </button>
        </>
      )
    }
    return (
      <>
        <strong>You’re all caught up</strong>
        <p>Nothing is waiting and nothing is due. Checked {relativeTime(mission.scannedAt, now)}.</p>
        <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void actions.checkForWork()}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </>
    )
  })()
  // The empty Up next card carries the main button; the header does not offer the same action twice
  const headerCheckVisible = next !== null && !classCandidates

  return (
    <div className="dash-page v2-page home-page today-page">
      <header className="dash-page-head">
        <div>
          <h1>{greetingOf(nowDate, state.profileName)}</h1>
          <p className="today-summary">{summary}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="af-btn af-btn--quiet" disabled={busy || portalScanning || noKey} title={`Fill the assignment open in your browser (${fillShortcutText})`} onClick={() => void api.fillPage()}>
            {busy && !isMissionRunning && !portalScanning ? 'Filling…' : 'Fill the page I’m on'}
          </button>
          {headerCheckVisible && (
            <button type="button" className="af-btn" disabled={checkDisabled} onClick={() => void actions.checkForWork()}>
              {checking ? 'Checking…' : 'Check for new work'}
            </button>
          )}
        </div>
      </header>

      <PageNotices list={props} actions={actions} now={now} engineFirst={noKey && !mission} />
      {runner.confirm}

      <div className="home-grid">
        <div className="home-main today-main">
          <BentoCard className="up-next" label="Up next">
            <p className="up-next-kicker">Up next</p>
            {next ? (
              <div className="up-next-body">
                <div className="up-next-text">
                  <h2 className="up-next-title">{next.title}</h2>
                  <p className="up-next-meta">{next.meta}</p>
                  <p className="up-next-why">{next.why}</p>
                </div>
                <button type="button" className="af-btn af-btn--primary up-next-btn" disabled={next.kind === 'check' || next.kind === 'study' ? false : next.disabled || (next.action === 'start' && lockStart)} onClick={() => act(next)}>
                  {next.button}
                </button>
              </div>
            ) : (
              <div className="empty-state empty-state--inline">{nothing}</div>
            )}
          </BentoCard>

          <BentoCard
            title="Homework"
            subtitle={listed.length === 0 && mission ? 'Nothing else is due this week.' : undefined}
            action={
              <button type="button" className="af-link-btn" onClick={() => openHomework()}>
                See all homework
              </button>
            }
          >
            {listed.length > 0 && (
              <HomeworkRows
                items={listed}
                now={nowDate}
                scheduleKinds={scheduleKinds}
                selectedId={null}
                onOpen={(item) => openHomework({ id: item.id, check: false })}
                onButton={(item, kind) => (kind === 'check' ? openHomework({ id: item.id, check: true }) : kind === 'practice' ? openPractice(item) : runner.startOne(item))}
                buttonDisabled={lockStart}
              />
            )}
          </BentoCard>
        </div>

        <div className="home-side">
          <BentoCard title="Study" subtitle={exam ? `${exam.title} · ${countdownWords(exam.daysLeft).toLowerCase()}` : undefined}>
            {exam ? (
              <div className="today-study">
                <p className="study-ready-label">Ready for this test</p>
                <p className="study-ready-pct">{readiness === null ? '…' : `${readiness}%`}</p>
                <div className="practice-bar" role="progressbar" aria-label="Readiness" aria-valuemin={0} aria-valuemax={100} aria-valuenow={readiness ?? 0}>
                  <span style={{ width: `${readiness ?? 0}%` }} />
                </div>
                <button type="button" className="af-btn af-btn--quiet" onClick={() => openStudy(exam.id, exam.course)}>
                  Practise
                </button>
              </div>
            ) : (
              <p className="bento-empty af-muted">When a test shows up in your courses, your readiness and practice appear here.</p>
            )}
            {habit && (
              <div className="today-goal" aria-label="Daily goal and streak">
                <div className="today-goal-row">
                  <span>Daily goal</span>
                  <small>
                    {habit.minutesToday} of {habit.goalMinutes} min
                  </small>
                </div>
                <div className="practice-bar practice-bar--small" role="progressbar" aria-label="Minutes toward today’s goal" aria-valuemin={0} aria-valuemax={habit.goalMinutes} aria-valuenow={habit.minutesToday}>
                  <span style={{ width: `${Math.round(Math.min(1, habit.goalMinutes > 0 ? habit.minutesToday / habit.goalMinutes : 0) * 100)}%` }} />
                </div>
                <div className="today-goal-row">
                  <Pill tone="study">{streakWords(habit.streakDays)}</Pill>
                  <small>{habit.paused ? 'Paused: nothing is due' : habit.practicedToday ? 'You practised today' : `About ${minutesWords(Math.max(0, habit.goalMinutes - habit.minutesToday))} to go`}</small>
                </div>
              </div>
            )}
          </BentoCard>
          <Announcements items={announcements} actions={actions} now={nowDate} />
        </div>
      </div>
      <UndoToast actions={actions} />
    </div>
  )
}
