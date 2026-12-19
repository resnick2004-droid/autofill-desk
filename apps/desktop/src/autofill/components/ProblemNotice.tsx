import { useEffect, useState } from 'react'
import type React from 'react'
import type {
  AutoFillAccent,
  AutoFillProgressPayload,
  AutoFillState,
  AutoFillTheme,
  PortalMissionPlan,
  SchoolSignInPayload
} from '@copilot/shared'
import { PROBLEM_ACTION_LABELS, PROBLEM_TAGS, problemsOf, type Problem, type ProblemAction } from './problem-states'

/**
 * One problem state (polish plan C9): one sentence and exactly one button. The same component is
 * used on Today (`variant="page"`, the notice style of autofill.css) and on the floating status bar
 * (`variant="bar"`, the pill style of overlay.css), so both say the same thing.
 */
export function ProblemNotice({
  problem,
  variant,
  onAction,
  label,
  disabled = false,
  theme = 'dark',
  accent = 'blue',
  onClose
}: {
  problem: Problem
  variant: 'page' | 'bar'
  onAction: (problem: Problem) => void
  /** A screen that cannot do the action itself names what its button does instead */
  label?: string
  /** Disables action button while another task/scan is active (never disables Stop) */
  disabled?: boolean
  theme?: AutoFillTheme
  accent?: AutoFillAccent
  /** The status bar's × (closes the bar; it is not a second action) */
  onClose?: () => void
}): React.JSX.Element {
  const text = label || PROBLEM_ACTION_LABELS[problem.action]
  const btnDisabled = disabled && problem.action !== 'stop'
  if (variant === 'page') {
    return (
      <div className={`notice notice--${problem.tone}`} role="alert" data-problem={problem.kind}>
        <span>{problem.sentence}</span>
        <button
          type="button"
          className={`af-btn af-btn--sm ${problem.action === 'stop' ? 'af-btn--danger' : ''}`}
          disabled={btnDisabled}
          onClick={() => onAction(problem)}
        >
          {text}
        </button>
      </div>
    )
  }
  const stage = problem.kind === 'rate-limit' ? 'retrying' : problem.tone === 'danger' ? 'error' : 'needs-input'
  return (
    <div className={`ov-pill ov-theme--${theme} ov-accent--${accent} ov-stage--${stage}`} data-problem={problem.kind} role="alert">
      <div className="ov-top">
        <div className="ov-left">
          <span className={`ov-dot ${problem.kind === 'rate-limit' ? 'ov-dot--pulse' : ''}`} />
          <div className="ov-text">
            <div className="ov-title-row">
              <span className="ov-stage-tag">{PROBLEM_TAGS[problem.kind]}</span>
              <span className="ov-title" title={problem.sentence}>
                {problem.short}
              </span>
            </div>
            {/* The whole sentence, on up to two lines (the bar is narrow) */}
            <div className="ov-detail" title={problem.sentence} style={BAR_SENTENCE}>
              {problem.sentence}
            </div>
          </div>
        </div>
        <div className="ov-right">
          <button
            className={`ov-btn ${problem.action === 'stop' ? 'ov-btn--stop' : 'ov-btn--primary'}`}
            onClick={() => onAction(problem)}
          >
            {text}
          </button>
          {onClose && (
            <button className="ov-close" title="Close status bar" aria-label="Close status bar" onClick={onClose}>
              ×
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

const BAR_SENTENCE: React.CSSProperties = {
  whiteSpace: 'normal',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  lineHeight: 1.25
}

/** Ticks every second while `on` (a pause's "resumes in 40 s" stays current) */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * Today's problem notices: signed out, paused for a rate limit, a class that could not be checked,
 * a question the app needs, a tab frozen by a pop-up — each with its one button.
 */
export function TodayProblems({
  state,
  mission,
  setMission,
  progress,
  running,
  busy = false,
  onCheckAgain,
  onShowList
}: {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  progress: AutoFillProgressPayload
  running: boolean
  /** True while a sweep or task is already running (disables Check again / Retry to avoid conflicts) */
  busy?: boolean
  /** Today's own "Check for new work" (finds the classes first when none are known) */
  onCheckAgain: () => void
  /** Shows the to-do list, where a task's question field is */
  onShowList: () => void
}): React.JSX.Element | null {
  const api = window.autofillApi!
  const [signIn, setSignIn] = useState<SchoolSignInPayload>(state.schoolSignIn)
  useEffect(() => setSignIn(state.schoolSignIn), [state.schoolSignIn])
  useEffect(() => api.onSchoolSignIn(setSignIn), [api])

  const where = progress.active ? progress.where : undefined
  const pausing = Boolean(where && where.step === 'waiting' && where.slowBecause === 'rate-limit')
  const now = useTick(pausing)
  const problems = problemsOf({
    signedOut:
      state.browserTransport === 'app-browser' && Boolean(state.portalHomeUrl) && signIn.state === 'signed-out' && !signIn.checking,
    school: hostOf(state.portalHomeUrl),
    running: running || progress.active,
    where,
    items: mission?.items ?? [],
    now
  })
  if (problems.length === 0) return null

  const act = (p: Problem): void => {
    const handlers: Record<ProblemAction, () => void> = {
      'sign-in': () => void api.signInToSchool(),
      stop: () => void api.stopRun(),
      'check-again': onCheckAgain,
      'type-question': () => {
        const item = mission?.items.find((i) => i.id === p.itemId)
        if (!item) return
        onShowList()
        // The task's row always shows its question field while it waits for one (QuestionAskBox)
        requestAnimationFrame(() => {
          const field = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${CSS.escape(`The question for ${item.title}`)}"]`)
          field?.scrollIntoView({ block: 'center', behavior: 'smooth' })
          field?.focus()
        })
      },
      'retry-task': () => {
        if (!p.itemId) return
        const id = p.itemId
        void api
          .updateMissionItem(id, { status: 'pending', selected: true })
          .then((next) => {
            setMission(next)
            void api.runMission({ itemIds: [id] })
          })
      }
    }
    handlers[p.action]()
  }

  const isBusy = busy || running || progress.active
  return (
    <>
      {problems.map((p) => (
        <ProblemNotice
          key={p.kind}
          problem={p}
          variant="page"
          disabled={isBusy && (p.action === 'check-again' || p.action === 'retry-task')}
          label={isBusy && p.action === 'check-again' ? 'Working…' : undefined}
          onAction={act}
        />
      ))}
    </>
  )
}
