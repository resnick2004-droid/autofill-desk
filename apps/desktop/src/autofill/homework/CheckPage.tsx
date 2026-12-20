import { useEffect, useState } from 'react'
import type React from 'react'
import type { AutoFillActionLogEntry, PortalMissionItem } from '@copilot/shared'
import { leftForYou, madeFilesOf, madeFolderOf, whatWasDone } from '../task-view-model'
import { plainDue } from '../today-model'
import { Chip } from '../components/UiPrimitives'
import { TaskNotes, WrittenCopy } from './TaskNotes'
import { actionLineOf, actionLogInOrder, actionOutcomeWords, checkAnswersOf, checkCountWords, checkSourceOf, handInChipOf } from './check-model'
import { courseCodeOf } from './homework-model'
import type { MissionActions } from './use-mission-actions'

/**
 * Check: what the app left for one task. Every answer it filled with where it came from, the
 * ones it is unsure of first, a count, one main button to open the portal and hand it in, "I
 * handed it in" to mark it done, and What the app did, read from the action log through the
 * service layer (`getActionLog`) so it lists what the app really did or was stopped from doing.
 */
export function CheckPage({
  item,
  actions,
  now,
  extra,
  onBack,
  onRedo,
  redoDisabled
}: {
  item: PortalMissionItem
  actions: MissionActions
  now: number
  /** A made file's own tools and a draft's fix box (refine-tools.tsx) */
  extra: React.ReactNode
  onBack: () => void
  /** Runs this one task again; a Submit for me task asks once first (the page's starter) */
  onRedo: () => void
  redoDisabled: boolean
}): React.JSX.Element {
  const api = window.autofillApi!
  const [log, setLog] = useState<AutoFillActionLogEntry[] | null>(null)
  useEffect(() => {
    let live = true
    setLog(null)
    api.getActionLog({ taskId: item.id, limit: 60 }).then(
      (entries) => live && setLog(Array.isArray(entries) ? entries : []),
      () => live && setLog([])
    )
    return () => {
      live = false
    }
  }, [api, item.id, item.result?.finishedAt])
  const answers = checkAnswersOf(item)
  const files = madeFilesOf(item)
  const folder = madeFolderOf(item)
  const done = whatWasDone(item)
  const finished = item.status === 'completed' || item.status === 'skipped'
  const chip = handInChipOf(item)
  const source = checkSourceOf(item)
  const entries = log ? actionLogInOrder(log) : []
  return (
    <div className="check-page">
      <button type="button" className="af-link-btn check-back" onClick={onBack}>
        ← Homework
      </button>
      <header className="check-head">
        <div>
          <h2>{item.title}</h2>
          <p className="panel-meta">
            {courseCodeOf(item.course)} · {plainDue(item, new Date(now))}
          </p>
        </div>
        <div className="check-head-main">
          {chip ? (
            <Chip tone={chip.tone}>{chip.label}</Chip>
          ) : (
            <>
              <button type="button" className="af-btn af-btn--primary" disabled={!item.url} onClick={() => void api.openPortalUrl(item.url)}>
                Open the portal to hand it in
              </button>
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => actions.patchItem(item.id, { status: 'completed', selected: false })}>
                I handed it in
              </button>
            </>
          )}
        </div>
      </header>

      <section className="check-answers" aria-label="Your answers">
        <div className="check-answers-head">
          <h3>Your answers</h3>
          <span className="check-count">{checkCountWords(answers)}</span>
        </div>
        {done && <p className="af-muted">{done}</p>}
        {answers.length > 0 && <p className="check-material"><strong>Course material the app was given:</strong> {source}</p>}
        {answers.length > 0 && (
          <ol className="check-list">
            {answers.map((a, i) => (
              <li key={`${i}:${a.label}`} className={`check-answer ${a.state === 'filled' ? '' : 'is-unsure'}`}>
                <div className="check-answer-top">
                  <span className="check-q">{a.label}</span>
                  {a.state === 'unsure' && <Chip tone="warn">Not sure</Chip>}
                  {a.state === 'prepared' && <Chip>Not typed in</Chip>}
                </div>
                <p className="check-a">{a.value}</p>
                {a.note && <small className="check-note">{a.note}</small>}
              </li>
            ))}
          </ol>
        )}
        {files.length > 0 && (
          <div className="deliv-actions">
            {files.map((f) => (
              <button key={f.path} type="button" className="af-btn af-btn--secondary af-btn--sm" onClick={() => void api.openLocalPath(f.path)}>
                Open {f.label}
              </button>
            ))}
            {folder && (
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.openLocalPath(folder)}>
                Show in folder
              </button>
            )}
          </div>
        )}
        <WrittenCopy item={item} />
        <TaskNotes item={item} />
        <p className="af-muted">
          <strong>Left for you:</strong> {leftForYou(item)}
        </p>
        <div className="panel-links">
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={redoDisabled} onClick={onRedo}>
            Do it again
          </button>
          {finished && (
            <button
              type="button"
              className="af-btn af-btn--quiet af-btn--sm"
              onClick={() => {
                actions.patchItem(item.id, { status: 'pending' })
                onBack()
              }}
            >
              Reopen
            </button>
          )}
        </div>
      </section>

      {extra}

      <section className="check-log" aria-label="What the app did">
        <h3>What the app did</h3>
        {log === null ? (
          <p className="af-muted">Reading the log…</p>
        ) : entries.length === 0 ? (
          <p className="af-muted">Nothing was recorded for this task yet.</p>
        ) : (
          <ul className="check-log-list">
            {entries.map((e, i) => (
              <li key={`${e.ts}:${i}`} className={e.outcome === 'refused' ? 'is-refused' : ''}>
                <span>{actionLineOf(e)}</span>
                <small>
                  {actionOutcomeWords(e)} · {new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  {e.outcome === 'refused' && e.reason ? ` · ${e.reason}` : ''}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
