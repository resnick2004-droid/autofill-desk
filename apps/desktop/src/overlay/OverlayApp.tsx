import { useEffect, useState } from 'react'
import type { AutoFillOverlayState, PagePopupChoice, PagePopupPrompt } from '@copilot/shared'
import { describeWhere, formatElapsed } from '../autofill/progress-words'
import { ProblemNotice, useTick } from '../autofill/components/ProblemNotice'
import { problemsOf, type Problem } from '../autofill/components/problem-states'

const INITIAL: AutoFillOverlayState = {
  visible: false,
  stage: 'idle',
  title: 'AutoFill Desk',
  detail: 'Ready',
  completed: 0,
  total: 0,
  accent: 'blue',
  theme: 'dark',
  running: false
}

const STAGE_BADGE: Record<AutoFillOverlayState['stage'], string> = {
  idle: 'Ready',
  reading: 'Reading',
  solving: 'Working',
  filling: 'Filling',
  scrolling: 'Reading',
  retrying: 'Paused',
  done: 'Done',
  stopped: 'Stopped',
  error: 'Didn’t finish',
  'needs-input': 'Needs you'
}

export default function OverlayApp(): React.JSX.Element {
  const api = window.autofillOverlayApi
  const [state, setState] = useState<AutoFillOverlayState>(INITIAL)
  const [stageElapsedSec, setStageElapsedSec] = useState(0)
  const [actionBusy, setActionBusy] = useState<'fill' | 'scan' | 'stop' | null>(null)

  useEffect(() => {
    setActionBusy(null)
  }, [state.running, state.stage, state.title])

  useEffect(() => {
    if (!api) return
    void api.getState().then(setState)
    return api.onState(setState)
  }, [api])

  useEffect(() => {
    if (!state.visible || !state.running) {
      setStageElapsedSec(0)
      return
    }
    setStageElapsedSec(0)
    const started = Date.now()
    const timer = setInterval(() => {
      setStageElapsedSec(Math.floor((Date.now() - started) / 1000))
    }, 500)
    return () => clearInterval(timer)
  }, [state.visible, state.running, state.stage, state.title])

  // Problem states (plan C9): while running show rate-limit pause; when idle show signed-out only
  // (never let a lingering background attention item permanently shadow idle/done/error actions!)
  const pausing = state.running && state.where?.step === 'waiting' && state.where.slowBecause === 'rate-limit'
  const now = useTick(Boolean(state.visible && pausing))
  const problems = problemsOf({
    signedOut: Boolean(state.signInAction),
    running: state.running,
    where: state.where,
    items: state.attention ?? [],
    now
  })
  const problem = state.running
    ? problems.find((p) => p.kind === 'rate-limit')
    : state.stage === 'idle'
      ? problems.find((p) => p.kind === 'signed-out')
      : undefined

  if (!state.visible) return <div className="ov-stage" />

  if (state.pagePopup) {
    return (
      <div className="ov-stage">
        <PagePopupBox
          popup={state.pagePopup}
          theme={state.theme}
          accent={state.accent}
          onAnswer={(choice) => void api?.answerPagePopup(state.pagePopup!.id, choice)}
          onDismiss={() => void api?.dismiss()}
        />
      </div>
    )
  }

  if (problem) {
    // The status bar cannot type a question or queue a task again: those buttons open the desk
    const act = (p: Problem): void => {
      if (p.action === 'sign-in') void api?.signIn()
      else if (p.action === 'stop') void api?.stop()
      else if (p.action === 'check-again') void api?.scanPortal()
      else void api?.openDashboard()
    }
    return (
      <div className="ov-stage">
        <ProblemNotice
          problem={problem}
          variant="bar"
          theme={state.theme}
          accent={state.accent}
          label={problem.action === 'retry-task' ? 'Open' : undefined}
          onAction={act}
          onClose={() => void api?.dismiss()}
        />
      </div>
    )
  }

  // Where the run is (course, task, step, document N of M, page N of M), when the app reports it
  const w = state.where && !(state.stage === 'idle' && !state.running) ? describeWhere(state.where) : null
  const title = w?.heading || state.title || 'AutoFill Desk'
  // The bar is narrow: the counts come first, then the short reason it is slow (the whole sentence
  // is in the tooltip and on the desk)
  const whereLine = w ? [w.counts.length ? w.counts.join(', ') : w.step, w.slowShort].filter(Boolean).join(' · ') : ''
  const detail = w ? whereLine.charAt(0).toUpperCase() + whereLine.slice(1) : state.detail
  const taskCountShort =
    state.where?.taskIndex && state.where?.taskTotal ? `${state.where.taskIndex}/${state.where.taskTotal}` : ''
  const fraction = w?.fraction ?? null
  const hasProgress = fraction !== null || state.total > 0
  const pct =
    fraction !== null
      ? Math.max(2, Math.round(fraction * 100))
      : state.total > 0
        ? Math.min(100, Math.round((state.completed / state.total) * 100))
        : 0
  const elapsed = w?.since ? formatElapsed(Date.now() - w.since) : stageElapsedSec >= 1 ? formatElapsed(stageElapsedSec * 1000) : ''
  const isIdle = state.stage === 'idle' && !state.running
  const isPaused = !state.running && state.stage === 'stopped' && /^paused/i.test(state.title || '')
  const stageBadgeLabel = isPaused ? 'Paused' : STAGE_BADGE[state.stage]
  const isWorking =
    state.stage === 'reading' ||
    state.stage === 'solving' ||
    state.stage === 'filling' ||
    state.stage === 'scrolling' ||
    state.stage === 'retrying'
  const isIndeterminate =
    isWorking &&
    fraction === null &&
    (!hasProgress ||
      state.stage === 'solving' ||
      state.stage === 'reading' ||
      state.stage === 'retrying' ||
      state.stage === 'scrolling')

  return (
    <div className="ov-stage">
      <div
        className={`ov-pill ov-theme--${state.theme} ov-accent--${state.accent} ov-stage--${state.stage}`}
      >
        <div className="ov-top">
          <div className="ov-left">
            <span className={`ov-dot ${isWorking ? 'ov-dot--pulse' : ''}`} />
            <div className="ov-text">
              <div className="ov-title-row">
                {!isIdle && <span className="ov-stage-tag">{stageBadgeLabel}</span>}
                <span className="ov-title" title={title}>
                  {title}
                </span>
                {isWorking && elapsed && <span className="ov-elapsed">{elapsed}</span>}
              </div>
              {detail && (
                <div className="ov-detail" title={w ? [w.step, ...w.counts, w.slow].filter(Boolean).join(' · ') : detail}>
                  {detail}
                </div>
              )}
            </div>
          </div>

          <div className="ov-right">
            {!isIdle && ((w && taskCountShort) || (!w && state.total > 0)) && (
              <span className="ov-count" title={w?.taskCount || undefined}>
                {w && taskCountShort ? taskCountShort : `${state.completed}/${state.total}`}
              </span>
            )}
            {state.running || isPaused ? (
              <button
                className="ov-btn ov-btn--stop"
                disabled={actionBusy === 'stop'}
                onClick={() => {
                  setActionBusy('stop')
                  void api?.stop()
                }}
              >
                {actionBusy === 'stop' ? 'Stopping…' : 'Stop'}
              </button>
            ) : isIdle ? (
              <>
                <button
                  className="ov-btn ov-btn--primary"
                  disabled={actionBusy !== null}
                  onClick={() => {
                    setActionBusy('fill')
                    void api?.start()
                  }}
                >
                  {actionBusy === 'fill' ? 'Filling…' : 'Fill this page'}
                </button>
                <button
                  className="ov-btn"
                  disabled={actionBusy !== null}
                  onClick={() => {
                    setActionBusy('scan')
                    void api?.scanPortal()
                  }}
                >
                  {actionBusy === 'scan' ? 'Checking…' : 'Check for new work'}
                </button>
                <button className="ov-btn" title="Open AutoFill Desk" onClick={() => void api?.openDashboard()}>
                  Open
                </button>
              </>
            ) : (
              <>
                {state.signInAction && (
                  <button className="ov-btn ov-btn--primary" onClick={() => void api?.signIn()}>
                    Sign in
                  </button>
                )}
                {state.actionLabel && state.actionPath && (
                  <button
                    className="ov-btn ov-btn--primary"
                    onClick={() => void api?.openLocalPath(state.actionPath!)}
                  >
                    {state.actionLabel}
                  </button>
                )}
                <button className="ov-btn" title="Open AutoFill Desk" onClick={() => void api?.openDashboard()}>
                  Open
                </button>
              </>
            )}
            <button
              className="ov-close"
              title="Close status bar"
              aria-label="Close status bar"
              onClick={() => void api?.dismiss()}
            >
              ×
            </button>
          </div>
        </div>

        {!isIdle && (
          <div className="ov-bar-track">
            {hasProgress && <div className="ov-bar-fill" style={{ width: `${pct}%` }} />}
            {isIndeterminate && <div className="ov-bar-shimmer" />}
            {!hasProgress && !isWorking && <div className="ov-bar-fill" />}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * A page's own pop-up (alert / confirm / prompt) in AutoFill Desk's browser, waiting for the student:
 * which site asks, its message, and the buttons that kind of pop-up has. Only a real click by the
 * student answers it — a click made by a script (not trusted) is ignored, and nothing answers it on
 * a timer or by default.
 */
function PagePopupBox({
  popup,
  theme,
  accent,
  onAnswer,
  onDismiss
}: {
  popup: PagePopupPrompt
  theme: AutoFillOverlayState['theme']
  accent: AutoFillOverlayState['accent']
  onAnswer: (choice: PagePopupChoice) => void
  onDismiss: () => void
}): React.JSX.Element {
  const [sent, setSent] = useState(false)
  useEffect(() => setSent(false), [popup.id])
  const click =
    (choice: PagePopupChoice) =>
    (e: React.MouseEvent<HTMLButtonElement>): void => {
      if (!e.isTrusted || sent) return
      setSent(true)
      onAnswer(choice)
    }
  const site = popup.site || 'A page'
  return (
    <div className={`ov-pill ov-theme--${theme} ov-accent--${accent} ov-stage--retrying`}>
      <div className="ov-top">
        <div className="ov-left">
          <span className="ov-dot ov-dot--pulse" />
          <div className="ov-text">
            <div className="ov-title-row">
              <span className="ov-stage-tag">PAUSED</span>
              <span className="ov-title" title={`${site} is asking you`}>
                {site} is asking you{popup.more > 0 ? ` (+${popup.more} more)` : ''}
              </span>
            </div>
            <div className="ov-detail" title={popup.message}>
              {popup.message ? `“${popup.message}”` : 'The page shows a pop-up without a message.'}
            </div>
          </div>
        </div>
        <div className="ov-right">
          <button className="ov-btn ov-btn--primary" disabled={sent} onClick={click('ok')}>
            OK
          </button>
          {popup.kind !== 'alert' && (
            <button className="ov-btn" disabled={sent} onClick={click('cancel')}>
              Cancel
            </button>
          )}
          <button className="ov-close" title="Close status bar" aria-label="Close status bar" onClick={onDismiss}>
            ×
          </button>
        </div>
      </div>
    </div>
  )
}
