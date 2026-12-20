/**
 * Homework: the student's tasks in three tabs (To do, Ready to check, Done), grouped by when they
 * are due. A row has a type badge, a title, a course code and due time, one pill and one quiet
 * button; clicking it opens the side panel, which holds the page's one main button. A finished
 * task opens on the Check page. The look and the rules follow docs/product/ux-rules.md.
 */
import { useEffect, useMemo, useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { dueGroupOf, relativeTime } from '../today-model'
import { Chip, Segmented } from '../components/UiPrimitives'
import { CheckPage } from '../homework/CheckPage'
import { homeworkGroupsOf, homeworkSummary, homeworkTabsOf, HOMEWORK_TABS, startAllOf } from '../homework/homework-model'
import { HomeworkRows } from '../homework/HomeworkRows'
import { isMissionRunningOf, PageNotices, UndoToast, useNow } from '../homework/PageNotices'
import { useRefineTools } from '../homework/refine-tools'
import { TaskPanel } from '../homework/TaskPanel'
import type { TaskListProps } from '../homework/task-list-props'
import { useMissionActions } from '../homework/use-mission-actions'
import { useTaskRunner } from '../homework/use-task-runner'

export interface HomeworkTabProps extends TaskListProps {
  /** Tasks the schedule found to be an exam or a quiz, by id */
  scheduleKinds: ReadonlyMap<string, 'exam' | 'quiz'>
  /** Practice for work the app cannot run (only-you work, or an exam with no link): its test on the Study page */
  openPractice: (item: PortalMissionItem) => void
  /** A task to open when the page appears (from Today): its panel, or its Check page */
  focus: { id: string; check: boolean; n: number } | null
}

export function HomeworkTab(props: HomeworkTabProps): React.JSX.Element {
  const { state, mission, view, setView, noKey, running, portalScanning, busy, fillShortcutText, scheduleKinds, openPractice, openSettings, classCandidates, focus } = props
  const api = window.autofillApi!
  const [selectedId, setSelectedId] = useState<string | null>(focus?.check ? null : (focus?.id ?? null))
  const [checkingId, setCheckingId] = useState<string | null>(focus?.check ? focus.id : null)
  const [dismissedDeliverableAt, setDismissedDeliverableAt] = useState<number | null>(null)
  // Today's Up next or a Homework row on Today opens one task here
  useEffect(() => {
    if (!focus) return
    setSelectedId(focus.check ? null : focus.id)
    setCheckingId(focus.check ? focus.id : null)
  }, [focus])
  const actions = useMissionActions(props)
  const runner = useTaskRunner(state.submitOff)
  const isMissionRunning = isMissionRunningOf(props)
  const checking = portalScanning || mission?.status === 'scanning'
  const now = useNow(props.progress.active || checking || isMissionRunning)
  const nowDate = new Date(now)
  const refine = useRefineTools({ setMission: props.setMission, applyState: props.applyState, setPortalErr: props.setPortalErr, noKey, portalScanning, running })

  const quickDeliverable = state.lastDeliverable && state.lastDeliverable.createdAt !== dismissedDeliverableAt ? state.lastDeliverable : null
  const items = mission?.items ?? []
  const tabs = useMemo(() => homeworkTabsOf(items), [items])
  const shown = tabs[view]
  const groups = homeworkGroupsOf(shown, nowDate)
  const overdue = tabs.list.filter((i) => dueGroupOf(i, nowDate) === 'overdue').length
  const startable = startAllOf(tabs.list)
  const selected = selectedId ? items.find((i) => i.id === selectedId && i.bucket === 'task') ?? null : null
  const checkingItem = checkingId ? items.find((i) => i.id === checkingId) ?? null : null
  const lockStart = isMissionRunning || running || portalScanning || noKey || runner.asking
  const appBrowser = state.browserTransport === 'app-browser'
  const knowsClasses = state.courseMap.length > 0
  const connected = !appBrowser || Boolean(state.portalHomeUrl) || knowsClasses
  const checkDisabled = checking || running || noKey
  const engineFirst = noKey && !mission && !knowsClasses
  const neverChecked = !mission || (portalScanning && !mission)

  const summary = checking && !mission
    ? 'Checking your school portal for work…'
    : !mission
      ? connected
        ? 'Not checked yet'
        : 'Your school isn’t connected yet'
      : `${homeworkSummary({ todo: tabs.list.length + tabs.ready.length, ready: tabs.ready.length, overdue })} · checked ${relativeTime(mission.scannedAt, now)}`

  const onButton = (item: PortalMissionItem, kind: 'start' | 'check' | 'practice'): void => {
    if (kind === 'check') setCheckingId(item.id)
    else if (kind === 'practice') openPractice(item)
    else runner.startOne(item)
  }

  // ---------------------------------------------------------------- the Check page

  if (checkingItem) {
    return (
      <div className="dash-page v2-page home-page">
        <header className="dash-page-head">
          <div>
            <h1>Check</h1>
            <p>Look over what the app left before you hand it in.</p>
          </div>
        </header>
        <PageNotices list={props} actions={actions} now={now} engineFirst={false} />
        <section className="bento-card">
          <CheckPage
            item={checkingItem}
            actions={actions}
            now={now}
            onBack={() => setCheckingId(null)}
            onRedo={() => runner.startOne(checkingItem)}
            redoDisabled={lockStart || !checkingItem.url}
            extra={checkingItem.deliverable || checkingItem.result?.written?.length ? refine.renderTaskFeedbackTools(`check-${checkingItem.id}`, checkingItem) : null}
          />
        </section>
        {runner.confirm}
        <UndoToast actions={actions} />
      </div>
    )
  }

  // ---------------------------------------------------------------- empty states

  const empty = ((): React.JSX.Element | null => {
    if (shown.length > 0) return null
    if (view === 'ready') return <div className="empty-state empty-state--quiet"><strong>Nothing to check yet</strong><p>When the app finishes a task, it waits here for you to look it over.</p></div>
    if (view === 'done') return <div className="empty-state empty-state--quiet"><strong>Nothing done yet</strong><p>Tasks you hand in or mark done move here.</p></div>
    if (engineFirst) {
      return (
        <div className="empty-state">
          <strong>Set up the app’s engine first</strong>
          <p>The engine reads your school portal and writes your answers. Once it is set up, check for new work here.</p>
          <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('advanced')}>Set up engine</button>
        </div>
      )
    }
    if (neverChecked && !connected) {
      return (
        <div className="empty-state">
          <strong>Connect your school</strong>
          <p>Add your school portal’s address and sign in once, and AutoFill Desk lists everything due.</p>
          <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('school')}>Connect your school</button>
        </div>
      )
    }
    if (neverChecked) {
      return (
        <div className="empty-state">
          <strong>Not checked yet</strong>
          <p>The app looks through your classes and lists everything due, soonest first.</p>
          <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void actions.checkForWork()}>{checking ? 'Checking…' : 'Check for new work'}</button>
        </div>
      )
    }
    return (
      <div className="empty-state">
        <strong>Nothing due</strong>
        <p>Checked {relativeTime(mission!.scannedAt, now)}.</p>
        <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void actions.checkForWork()}>{checking ? 'Checking…' : 'Check again'}</button>
      </div>
    )
  })()
  // A list's empty state carries the one main action, so the header does not offer it twice
  const emptyCarriesCheck = view === 'list' && empty !== null
  const headerCheckVisible = !emptyCarriesCheck && !classCandidates

  // ---------------------------------------------------------------- the list

  return (
    <div className="dash-page v2-page home-page">
      <header className="dash-page-head">
        <div>
          <h1>Homework</h1>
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

      <PageNotices list={props} actions={actions} now={now} engineFirst={engineFirst && view === 'list'} />
      {runner.confirm}

      {quickDeliverable && (
        <section className="af-card">
          <div className="af-card-head">
            <div className="task-title-line">
              <h2>{quickDeliverable.title}</h2>
              <Chip tone="ok">Files ready</Chip>
            </div>
            <button type="button" className="icon-btn" aria-label="Dismiss" title="Dismiss" onClick={() => setDismissedDeliverableAt(quickDeliverable.createdAt)}>
              ×
            </button>
          </div>
          <p className="af-muted">Made from the submission page open in your browser. Its Comments box was left alone.</p>
          {refine.renderDeliverable(`quick-${quickDeliverable.createdAt}`, quickDeliverable.title, quickDeliverable.summary, quickDeliverable.course)}
        </section>
      )}

      <div className="home-grid">
        <section className="bento-card home-main" aria-label="Your homework">
          {(mission || knowsClasses) && (
            <div className="today-bar">
              <Segmented
                label="What to show"
                value={view}
                onChange={(v) => {
                  setView(v)
                  setSelectedId(null)
                }}
                options={HOMEWORK_TABS.map((t) => ({ value: t.value, label: t.label, count: tabs[t.value].length }))}
              />
              {view === 'list' && startable.length >= 2 && (
                <button type="button" className="af-btn af-btn--quiet" disabled={lockStart} onClick={() => runner.startAll(startable)}>
                  Start all · {startable.length}
                </button>
              )}
              {view === 'done' && shown.length > 0 && !isMissionRunning && (
                <button type="button" className="af-link-btn af-link--muted" onClick={() => void actions.removeItems(shown.map((i) => i.id), `Cleared ${shown.length} finished item${shown.length === 1 ? '' : 's'}`)}>
                  Clear all
                </button>
              )}
            </div>
          )}
          {empty}
          <div className="task-groups">
            {groups.map((g) => (
              <section key={g.key} className={`task-group task-group--${g.key}`}>
                <div className="task-group-head">
                  <h3>
                    {g.label}
                    <span className="seg-count">{g.items.length}</span>
                  </h3>
                </div>
                <HomeworkRows
                  items={g.items}
                  now={nowDate}
                  scheduleKinds={scheduleKinds}
                  selectedId={selected?.id ?? null}
                  onOpen={(item) => setSelectedId(item.id === selected?.id ? null : item.id)}
                  onButton={onButton}
                  buttonDisabled={lockStart}
                />
              </section>
            ))}
          </div>
          {mission && tabs.done.length > 0 && view !== 'done' && (
            <div className="done-summary-line">
              <span>
                {tabs.done.length} done <Chip tone="ok">✓</Chip>
              </span>
              <button type="button" className="af-link-btn af-link--muted done-summary-action" onClick={() => setView('done')}>
                Show in Done
              </button>
            </div>
          )}
        </section>
        {selected && (
          <div className="home-side">
            <TaskPanel
              item={selected}
              list={props}
              actions={actions}
              now={now}
              scheduleKind={scheduleKinds.get(selected.id)}
              startDisabled={lockStart}
              onStart={() => runner.startOne(selected)}
              onCheck={() => setCheckingId(selected.id)}
              onPractice={() => openPractice(selected)}
              onClose={() => setSelectedId(null)}
            />
          </div>
        )}
      </div>
      <UndoToast actions={actions} />
    </div>
  )
}
