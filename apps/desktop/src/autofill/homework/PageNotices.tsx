import { useEffect, useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { describeWhere, formatElapsed } from '../progress-words'
import { lastRunWords, toDoCountsOf } from '../today-model'
import { TodayProblems } from '../components/ProblemNotice'
import { TaskSteps } from '../components/TaskSteps'
import type { MissionActions } from './use-mission-actions'
import type { TaskListProps } from './task-list-props'

/** Ticks once a second while `on`, so elapsed times and "checked … ago" stay current */
export function useNow(on: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), on ? everyMs : 30_000)
    return () => clearInterval(t)
  }, [on, everyMs])
  return now
}

export const isMissionRunningOf = (list: Pick<TaskListProps, 'mission'>): boolean => list.mission?.status === 'running' || list.mission?.status === 'paused'

/** The live line of a run (or a check for work): where it is, in plain words, with Pause, Skip and Stop */
export function ProgressPanel({ list, now }: { list: TaskListProps; now: number }): React.JSX.Element {
  const api = window.autofillApi!
  const { mission, progress, portalScanning, setPortalScanning, setMission } = list
  const isMissionRunning = isMissionRunningOf(list)
  const checking = portalScanning || mission?.status === 'scanning'
  const where = progress.active ? progress.where : undefined
  const w = where ? describeWhere(where) : null
  const runningItem = mission?.items.find((i) => i.id === mission.currentItemId)
  const heading = w?.heading || (runningItem ? `${runningItem.course} · ${runningItem.title}` : '')
  const step = w?.step || progress.title || (checking ? 'Checking for new work' : 'Working')
  const detail = w ? [w.item ? `“${w.item}”` : '', ...w.counts].filter(Boolean).join(' · ') : progress.detail
  const fraction = w?.fraction ?? (progress.total > 0 ? Math.min(1, progress.completed / progress.total) : null)
  const since = w?.since ?? null
  const runPos = w?.taskCount || (progress.total > 0 && !w ? `${progress.completed} of ${progress.total}` : '')
  // A task of a run shows its step list (TaskSteps), which carries the current step's detail
  const steps = where && w && where.task && where.step !== 'finding-work' ? (
    <TaskSteps where={where} words={w} item={runningItem} now={now} paused={mission?.status === 'paused'} />
  ) : null
  return (
    <section className="progress-panel" role="status" aria-live="polite">
      <div className="progress-top">
        <div className="progress-copy">
          {heading && <span className="progress-where">{heading}</span>}
          {!steps && (
            <span className="progress-step">
              {mission?.status === 'paused' ? 'Paused' : step}
              {detail ? <span className="progress-detail"> — {detail}</span> : null}
            </span>
          )}
          {!steps && w?.slow && <span className="progress-slow">{w.slow}</span>}
        </div>
        <div className="page-actions">
          {isMissionRunning && (
            <>
              <button type="button" className="af-btn af-btn--sm" onClick={() => void api.togglePauseMission().then(setMission)}>
                {mission?.status === 'paused' ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.skipCurrentMissionItem()}>
                Skip this task
              </button>
            </>
          )}
          <button
            type="button"
            className="af-btn af-btn--sm af-btn--danger"
            onClick={() => {
              setPortalScanning(false)
              void api.stopRun()
            }}
          >
            Stop
          </button>
        </div>
      </div>
      {steps}
      <div className="progress-foot">
        <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fraction !== null ? Math.round(fraction * 100) : undefined}>
          <div className={`progress-fill ${fraction === null ? 'is-indeterminate' : ''}`} style={fraction !== null ? { width: `${Math.max(2, Math.round(fraction * 100))}%` } : undefined} />
        </div>
        {runPos && <span className="progress-time">{runPos}</span>}
        {since && !steps && <span className="progress-time">{formatElapsed(now - since)} so far</span>}
      </div>
    </section>
  )
}

/**
 * Everything a page says above its list besides the list: the live run, the line after a run, the
 * problems (signed out, rate limit, a question), the engine and permission nudges, errors and a
 * class with no work found. Both pages place it.
 */
export function PageNotices({
  list,
  actions,
  now,
  engineFirst
}: {
  list: TaskListProps
  actions: MissionActions
  now: number
  /** The page's empty state already carries "Set up engine" */
  engineFirst: boolean
}): React.JSX.Element {
  const api = window.autofillApi!
  const { state, mission, setMission, applyState, progress, running, busy, noKey, isMac, permissions, portalScanning, setPortalErr, portalErr, actionError, classCandidates, setView, openSettings } = list
  const [dismissedPerms, setDismissedPerms] = useState(false)
  const [inspectingCourse, setInspectingCourse] = useState<string | null>(null)
  const isMissionRunning = isMissionRunningOf(list)
  const showProgress = progress.active || portalScanning || isMissionRunning
  const silentCourses = mission?.silentCourses ?? []
  const missingScreen = Boolean(permissions && permissions.screen !== 'granted')
  const missingAccess = Boolean(permissions && !permissions.accessibility)
  const showPermNudge = isMac && !noKey && !dismissedPerms && (missingScreen || missingAccess)
  const lastRun = !mission || mission.status !== 'completed' ? '' : lastRunWords(toDoCountsOf(mission.items as PortalMissionItem[]))
  const inspectCourse = async (input: { name: string; courseUrl?: string }): Promise<void> => {
    setInspectingCourse(input.name)
    setPortalErr('')
    try {
      const res = await api.inspectCourse(input)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error && !/^(?:stopped|class mapping stopped)/i.test((res.error || '').trim())) setPortalErr(res.error)
    } finally {
      setInspectingCourse(null)
    }
  }
  return (
    <>
      {showProgress && <ProgressPanel list={list} now={now} />}
      {!showProgress && lastRun && (
        <div className="notice" role="status">
          <span>
            <strong>Finished.</strong> {lastRun}
          </span>
        </div>
      )}
      <TodayProblems
        state={state}
        mission={mission}
        setMission={setMission}
        progress={progress}
        running={running}
        busy={busy || portalScanning || isMissionRunning}
        onCheckAgain={() => void actions.checkForWork()}
        onShowList={() => setView('list')}
      />
      {noKey && !engineFirst && (
        <div className="notice notice--warn">
          <span>The app’s engine isn’t set up yet, so it can’t read or write anything.</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => openSettings('advanced')}>
            Set up engine
          </button>
        </div>
      )}
      {showPermNudge && (
        <div className="notice">
          <span>
            Allow {[missingScreen ? 'Screen Recording' : null, missingAccess ? 'Accessibility' : null].filter(Boolean).join(' and ')} so the app can read charts and type where a page blocks it.
          </span>
          <div className="af-inline-compact">
            {missingScreen && (
              <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('screen')}>
                Screen Recording
              </button>
            )}
            {missingAccess && (
              <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('accessibility')}>
                Accessibility
              </button>
            )}
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setDismissedPerms(true)}>
              Later
            </button>
          </div>
        </div>
      )}
      {(portalErr || actionError) && (
        <div className="notice notice--danger" role="alert">
          <span>{portalErr || actionError}</span>
          {portalErr && (
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setPortalErr('')}>
              Dismiss
            </button>
          )}
        </div>
      )}
      {silentCourses.length > 0 && !classCandidates && (
        <div className="notice">
          <span>
            No work found for <strong>{silentCourses.map((s) => s.name).join(', ')}</strong>
          </span>
          <div className="af-inline-compact">
            {silentCourses[0].courseUrl && (
              <button
                type="button"
                className="af-btn af-btn--sm"
                disabled={portalScanning || running || Boolean(inspectingCourse)}
                onClick={() => void inspectCourse({ name: silentCourses[0].name, courseUrl: silentCourses[0].courseUrl })}
              >
                {inspectingCourse === silentCourses[0].name ? 'Checking…' : `Look in ${silentCourses[0].name}`}
              </button>
            )}
            <button
              type="button"
              className="af-btn af-btn--quiet af-btn--sm"
              onClick={() =>
                void api
                  .addCourseMapEntry({ name: silentCourses[0].name, courseUrl: silentCourses[0].courseUrl, location: 'in-person', workLabel: 'Paused' })
                  .then((r) => applyState(r.state))
              }
            >
              Ignore
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/** The seven-second Undo after a removal */
export function UndoToast({ actions }: { actions: MissionActions }): React.JSX.Element | null {
  const { undoToast } = actions
  if (!undoToast) return null
  return (
    <div className="ws-undo-toast" role="status" aria-live="polite">
      <span>{undoToast.message}</span>
      <button type="button" className="af-btn af-btn--sm" onClick={() => void actions.undo()}>
        Undo
      </button>
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={actions.dismissUndo}>
        ×
      </button>
    </div>
  )
}
