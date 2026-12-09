import { useEffect, useState } from 'react'
import type { AutoFillOverlayState } from '@copilot/shared'

const INITIAL: AutoFillOverlayState = {
  visible: false,
  stage: 'idle',
  title: 'AutoFill Desk',
  detail: 'Ready to fill webpage',
  completed: 0,
  total: 0,
  accent: 'blue',
  theme: 'dark',
  running: false
}

const STAGE_BADGE: Record<AutoFillOverlayState['stage'], string> = {
  idle: 'READY',
  reading: 'SCANNING',
  solving: 'WORKING',
  filling: 'ANSWERING',
  scrolling: 'SCROLLING',
  retrying: 'RETRYING',
  done: 'DONE',
  stopped: 'STOPPED',
  error: 'FAILED'
}

export default function OverlayApp(): React.JSX.Element {
  const api = window.autofillOverlayApi
  const [state, setState] = useState<AutoFillOverlayState>(INITIAL)
  const [stageElapsedSec, setStageElapsedSec] = useState(0)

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

  if (!state.visible) return <div className="ov-stage" />

  const hasProgress = state.total > 0
  const pct = hasProgress ? Math.min(100, Math.round((state.completed / state.total) * 100)) : 0
  const isIdle = state.stage === 'idle' && !state.running
  const isWorking =
    state.stage === 'reading' ||
    state.stage === 'solving' ||
    state.stage === 'filling' ||
    state.stage === 'scrolling' ||
    state.stage === 'retrying'
  const isIndeterminate =
    isWorking &&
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
                <span className="ov-stage-tag">{STAGE_BADGE[state.stage]}</span>
                <span className="ov-title">{state.title || 'AutoFill Desk'}</span>
                {isWorking && stageElapsedSec >= 1 && (
                  <span className="ov-elapsed">{stageElapsedSec}s</span>
                )}
              </div>
              {state.detail && <div className="ov-detail">{state.detail}</div>}
            </div>
          </div>

          <div className="ov-right">
            {hasProgress && !isIdle && (
              <span className="ov-count">
                {state.completed}/{state.total}
              </span>
            )}
            {state.running ? (
              <button className="ov-btn ov-btn--stop" onClick={() => void api?.stop()}>
                Stop
              </button>
            ) : isIdle ? (
              <>
                <button className="ov-btn ov-btn--primary" onClick={() => void api?.start()}>
                  Fill Page
                </button>
                <button
                  className="ov-btn"
                  title="Run Daily Sweep across your mapped classes"
                  onClick={() => void api?.scanPortal()}
                >
                  Sweep
                </button>
                <button className="ov-btn" onClick={() => void api?.openDashboard()}>
                  Desk
                </button>
              </>
            ) : (
              <>
                {state.actionLabel && state.actionPath && (
                  <button
                    className="ov-btn ov-btn--primary"
                    onClick={() => void api?.openLocalPath(state.actionPath!)}
                  >
                    {state.actionLabel}
                  </button>
                )}
                <button className="ov-btn" onClick={() => void api?.openDashboard()}>
                  Desk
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
