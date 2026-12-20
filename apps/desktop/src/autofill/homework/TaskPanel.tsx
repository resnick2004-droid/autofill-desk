import type React from 'react'
import type { PortalCompletionMode, PortalMissionItem } from '@copilot/shared'
import { QuestionAskBox } from '../QuestionAskBox'
import { describeWhere } from '../progress-words'
import { laneOf, plainDue } from '../today-model'
import { ChoiceCard, Chip, SidePanel } from '../components/UiPrimitives'
import { TaskSteps } from '../components/TaskSteps'
import { TaskNotes } from './TaskNotes'
import type { MissionActions } from './use-mission-actions'
import type { TaskListProps } from './task-list-props'
import { assessmentLine, courseCodeOf, isReadyToCheck, isStudentOnly, MAIN_MODES, MORE_MODES, modeMeta, panelStepsOf } from './homework-model'

/**
 * One task's side panel. It tells what the app does in three numbered steps that follow the mode,
 * lets the student choose how far the app goes (Review first or Submit for me up front, Prepare
 * only and Step by step under More ways), says what the course and the page say about a graded
 * quiz or AI tools (it informs and never blocks), and holds the page's one main button. Choosing
 * only changes the task's mode: a mode that hands work in asks once, at Start, naming the task.
 */
export function TaskPanel({
  item,
  list,
  actions,
  now,
  scheduleKind,
  startDisabled,
  onStart,
  onCheck,
  onPractice,
  onClose
}: {
  item: PortalMissionItem
  list: TaskListProps
  actions: MissionActions
  now: number
  scheduleKind?: 'exam' | 'quiz'
  startDisabled: boolean
  onStart: () => void
  onCheck: () => void
  onPractice: () => void
  onClose: () => void
}): React.JSX.Element {
  const api = window.autofillApi!
  const { mission, progress } = list
  const lane = laneOf(item)
  const chooses = lane === 'fillable' && Boolean(item.url)
  const isMissionRunning = mission?.status === 'running' || mission?.status === 'paused'
  const isCurrent = mission?.currentItemId === item.id && isMissionRunning
  const lock = isMissionRunning && isCurrent
  const finished = item.status === 'completed' || item.status === 'skipped'
  const where = progress.active ? progress.where : undefined
  const words = where ? describeWhere(where) : null
  const quiz = assessmentLine(item)
  const steps = panelStepsOf(item)
  const mode = item.completionMode as PortalCompletionMode
  const moreOpen = MORE_MODES.includes(mode)
  const choose = (m: PortalCompletionMode): void => actions.patchItem(item.id, { completionMode: m })

  let main: { label: string; onClick: () => void; disabled: boolean }
  if (finished || isReadyToCheck(item)) main = { label: 'Check', onClick: onCheck, disabled: false }
  else if (isStudentOnly(item, scheduleKind)) main = { label: 'Practice for this', onClick: onPractice, disabled: false }
  else main = { label: item.status === 'running' ? 'Working…' : 'Start', onClick: onStart, disabled: startDisabled || !item.url || item.status === 'running' }

  return (
    <SidePanel title={item.title} onClose={onClose}>
      <p className="panel-meta">
        <span>{courseCodeOf(item.course)}</span> · <span>{plainDue(item, new Date(now))}</span>
        {item.status === 'ready-review' && (
          <>
            {' '}
            <Chip tone="ok">Ready to check</Chip>
          </>
        )}
      </p>

      <TaskNotes item={item} />
      {quiz && <div className="panel-note panel-note--quiz">{quiz}</div>}
      {item.aiUseRule && (
        <div className="panel-note">
          <strong>What the course says about AI tools</strong>
          <p>{item.aiUseRule}</p>
          <small>The app shows this and never blocks you because of it.</small>
        </div>
      )}

      {isCurrent && where && words && where.task ? (
        <section className="panel-section" aria-label="Progress">
          <h3>Working on it now</h3>
          <TaskSteps where={where} words={words} item={item} now={now} paused={mission?.status === 'paused'} />
        </section>
      ) : (
        <section className="panel-section" aria-label="What the app does">
          <h3>What the app does</h3>
          <ol className="panel-steps">
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>
      )}

      {chooses && !finished && (
        <section className="panel-section" aria-label="How far the app goes">
          <h3>How far the app goes</h3>
          <div className="choice-grid" role="radiogroup" aria-label={`How far the app goes on ${item.title}`}>
            {MAIN_MODES.map((m) => (
              <ChoiceCard key={m} checked={mode === m} disabled={lock} title={modeMeta(m).label} onChoose={() => choose(m)}>
                {modeMeta(m).description}
              </ChoiceCard>
            ))}
          </div>
          <details className="more-ways" open={moreOpen}>
            <summary>More ways</summary>
            <div className="more-ways-body" role="radiogroup" aria-label={`More ways for ${item.title}`}>
              {MORE_MODES.map((m) => (
                <ChoiceCard key={m} checked={mode === m} disabled={lock} title={modeMeta(m).label} onChoose={() => choose(m)}>
                  {modeMeta(m).description}
                </ChoiceCard>
              ))}
            </div>
          </details>
        </section>
      )}

      {item.questionNeeded && (
        <QuestionAskBox
          key={`${item.id}:${item.questionNeeded.where}`}
          title={item.title}
          initial={item.studentQuestion || ''}
          disabled={lock}
          onSave={(question) => api.updateMissionItem(item.id, { studentQuestion: question }).then(list.setMission)}
        />
      )}

      <button type="button" className="af-btn af-btn--primary panel-main" disabled={main.disabled} onClick={main.onClick}>
        {main.label}
      </button>

      <div className="panel-links">
        <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={!item.url} onClick={() => void api.openPortalUrl(item.url)}>
          Open on the portal
        </button>
        {finished ? (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={lock} onClick={() => actions.patchItem(item.id, { status: 'pending' })}>
            Reopen
          </button>
        ) : (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={lock} onClick={() => actions.patchItem(item.id, { status: 'completed', selected: false })}>
            Mark done
          </button>
        )}
        {main.label === 'Check' && lane !== 'student-only' && (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={startDisabled || !item.url} onClick={onStart}>
            Do it again
          </button>
        )}
        <button
          type="button"
          className="af-btn af-btn--quiet af-btn--sm af-btn--danger"
          disabled={lock}
          onClick={() => {
            void actions.removeItems([item.id], `Removed “${item.title}”`)
            onClose()
          }}
        >
          Remove from list
        </button>
      </div>
    </SidePanel>
  )
}
