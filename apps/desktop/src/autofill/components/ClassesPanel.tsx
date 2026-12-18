/**
 * Your classes (moved from Automate → Classes into Courses, UI v2): confirm the classes found on
 * the portal, where each class's work lives, files to add to a class, and adding a class by hand.
 * Every action here is the one the list had; nothing new is read or sent.
 */
import { useState } from 'react'
import type React from 'react'
import type { AutoFillState, CourseWorkLocation, DiscoveredClassCandidate, PortalMissionPlan } from '@copilot/shared'
import { relativeTime } from '../today-model'
import { Chip } from './UiPrimitives'

export interface ClassesPanelProps {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  running: boolean
  noKey: boolean
  deepCourses: boolean
  portalScanning: boolean
  setPortalScanning: (v: boolean) => void
  setPortalErr: (v: string) => void
  classCandidates: DiscoveredClassCandidate[] | null
  setClassCandidates: React.Dispatch<React.SetStateAction<DiscoveredClassCandidate[] | null>>
  /** The classes were confirmed or the open tab was read: show the new list on Home. */
  onConfirmed: () => void
}

const isUserStopError = (err?: string): boolean => Boolean(err && /^(?:stopped|class mapping stopped)/i.test(err.trim()))

export function ClassesPanel(props: ClassesPanelProps): React.JSX.Element {
  const { state, mission, setMission, applyState, running, noKey, deepCourses, portalScanning, setPortalScanning, setPortalErr, classCandidates, setClassCandidates, onConfirmed } = props
  const api = window.autofillApi!
  const [showAddClass, setShowAddClass] = useState(false)
  const [newCourseName, setNewCourseName] = useState('')
  const [newCourseUrl, setNewCourseUrl] = useState('')
  const [inspectingCourse, setInspectingCourse] = useState<string | null>(null)
  const now = Date.now()
  const appBrowser = state.browserTransport === 'app-browser'
  const portalHost = (() => {
    if (!state.portalHomeUrl) return ''
    try {
      return new URL(state.portalHomeUrl).hostname
    } catch {
      return state.portalHomeUrl
    }
  })()

  const findClassesAgain = async (): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.discoverClasses()
      if (!res.ok) {
        if (res.error && !isUserStopError(res.error)) setPortalErr(res.error)
        return
      }
      if (res.candidates.length === 0) {
        setPortalErr('No classes found. Open your school portal’s home page, then try again.')
        return
      }
      setClassCandidates(res.candidates)
    } finally {
      setPortalScanning(false)
    }
  }

  const confirmClasses = async (selected: DiscoveredClassCandidate[]): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.mapClasses(selected)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (res.ok) {
        setClassCandidates(null)
        onConfirmed()
      }
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
    } finally {
      setPortalScanning(false)
    }
  }

  const readOpenTab = async (): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = mission ? await api.scanAndMergePortal({ deepCourses }) : await api.scanPortal({ deepCourses })
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
      if (res.ok) onConfirmed()
    } finally {
      setPortalScanning(false)
    }
  }

  const inspectCourse = async (input: { courseId?: string; name: string; courseUrl?: string }): Promise<void> => {
    setInspectingCourse(input.name)
    setPortalErr('')
    try {
      const res = await api.inspectCourse(input)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
    } finally {
      setInspectingCourse(null)
    }
  }

  const addCourse = async (attachActiveTab: boolean): Promise<void> => {
    if (!newCourseName.trim()) return
    setPortalErr('')
    const res = await api.addCourseMapEntry({
      name: newCourseName.trim(),
      workUrl: attachActiveTab ? undefined : newCourseUrl.trim() || undefined,
      location: newCourseUrl.trim() || attachActiveTab ? 'external' : 'dashboard',
      attachActiveTab
    })
    applyState(res.state)
    if (!res.ok && res.error) setPortalErr(res.error)
    else {
      setNewCourseName('')
      setNewCourseUrl('')
    }
  }

  return (
    <div className="task-groups">
      {classCandidates && (
        <section className="section">
          <div className="section-head">
            <div>
              <h2>Confirm your classes</h2>
              <p>Only this term’s classes are checked. Uncheck any you don’t want the app to look at.</p>
            </div>
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setClassCandidates(null)}>
              Cancel
            </button>
          </div>
          <div className="task-list">
            {classCandidates.map((cand, idx) => (
              <label key={`${cand.name}_${idx}`} className={`class-pick-row ${cand.termStatus !== 'active' ? 'is-inactive-term' : ''}`}>
                <span className="task-check">
                  <input
                    type="checkbox"
                    checked={cand.selected}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setClassCandidates((prev) => (prev ? prev.map((c, i) => (i === idx ? { ...c, selected: checked } : c)) : null))
                    }}
                  />
                </span>
                <span className="task-title task-title--plain cm-picker-name">{cand.name}</span>
                <span className="af-muted">{cand.termLabel || ''}</span>
                <Chip tone={cand.termStatus === 'active' ? 'ok' : 'neutral'}>
                  {cand.termStatus === 'active' ? 'This term' : cand.termStatus === 'past' ? 'Past' : 'Upcoming'}
                </Chip>
              </label>
            ))}
          </div>
          <div className="class-pick-foot">
            <span className="af-muted">
              {classCandidates.filter((c) => c.selected).length} of {classCandidates.length} checked
            </span>
            <button
              type="button"
              className="af-btn af-btn--primary"
              disabled={portalScanning || classCandidates.filter((c) => c.selected).length === 0}
              onClick={() => void confirmClasses(classCandidates)}
            >
              {portalScanning ? 'Finding what is due…' : classCandidates.filter((c) => c.selected).length === 1 ? 'Use this class' : `Use these ${classCandidates.filter((c) => c.selected).length} classes`}
            </button>
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Your classes</h2>
            <p>
              Where the app looks for each class’s work.
              {portalHost && (
                <>
                  {' '}
                  School portal:{' '}
                  <button type="button" className="af-link" title={state.portalHomeUrl} onClick={() => void api.openPortalUrl(state.portalHomeUrl)}>
                    {portalHost} ↗
                  </button>
                </>
              )}
            </p>
          </div>
          <div className="page-actions">
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setShowAddClass((v) => !v)}>
              {showAddClass ? 'Close' : 'Add a class'}
            </button>
            {!appBrowser && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={portalScanning || running || noKey}
                title="Read the page open in your browser and add what is due on it to the list"
                onClick={() => void readOpenTab()}
              >
                Read the open tab
              </button>
            )}
            <button
              type="button"
              className="af-btn af-btn--sm"
              disabled={portalScanning || running || noKey}
              onClick={() => void findClassesAgain()}
            >
              {state.courseMap.length ? 'Find my classes again' : 'Find my classes'}
            </button>
          </div>
        </div>

        {showAddClass && (
          <form
            className="class-add"
            onSubmit={(e) => {
              e.preventDefault()
              void addCourse(false)
            }}
          >
            <input
              className="af-input"
              aria-label="Class or inbox name"
              placeholder="Class or inbox name (e.g. ECON-321, School Email)"
              value={newCourseName}
              onChange={(e) => setNewCourseName(e.target.value)}
            />
            <input
              className="af-input"
              aria-label="Address (optional)"
              placeholder="Address (optional — e.g. a homework site)"
              value={newCourseUrl}
              onChange={(e) => setNewCourseUrl(e.target.value)}
            />
            {!appBrowser && (
              <button type="button" className="af-btn af-btn--quiet" disabled={!newCourseName.trim()} onClick={() => void addCourse(true)}>
                Use the open tab
              </button>
            )}
            <button type="submit" className="af-btn" disabled={!newCourseName.trim()}>
              Add
            </button>
          </form>
        )}

        {state.courseMap.length === 0 ? (
          classCandidates ? null : <div className="empty-state empty-state--quiet">
            <strong>No classes yet</strong>
            <p>Check for new work and the app finds your classes on your school portal first.</p>
          </div>
        ) : (
          <div className="task-list">
            {state.courseMap.map((c) => {
              const loc: CourseWorkLocation = !c.enabled ? 'in-person' : c.location
              const notes = state.courseContextCounts?.[c.id] ?? 0
              return (
                <div key={c.id} className={`class-row ${!c.enabled ? 'is-disabled' : ''}`}>
                  <div className="class-row-main">
                    <div className="task-title-line">
                      <span className="task-title task-title--plain">{c.name}</span>
                      {c.needsSignIn && <Chip tone="warn">Sign-in needed</Chip>}
                    </div>
                    <div className="task-meta">
                      {c.workUrl ? (
                        <button type="button" className="class-link" title={c.workUrl} onClick={() => void api.openPortalUrl(c.workUrl)}>
                          {c.workLabel || 'Open where its work is'} ↗
                        </button>
                      ) : (
                        <span>{c.workLabel || 'No link set'}</span>
                      )}
                      {c.lastCheckedAt ? (
                        <>
                          <span className="sep">·</span>
                          <span>checked {relativeTime(c.lastCheckedAt, now)}</span>
                        </>
                      ) : null}
                      {notes > 0 && (
                        <>
                          <span className="sep">·</span>
                          <span>{notes} saved note{notes === 1 ? '' : 's'}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="task-side">
                    {c.needsSignIn && (
                      <button
                        type="button"
                        className="af-btn af-btn--sm"
                        disabled={portalScanning || running || inspectingCourse === c.name}
                        title={`Check ${c.name} again after signing in`}
                        onClick={() => void inspectCourse({ courseId: c.id, name: c.name, courseUrl: c.workUrl || c.courseUrl })}
                      >
                        {inspectingCourse === c.name ? 'Checking…' : 'Try again'}
                      </button>
                    )}
                    <select
                      className="af-select af-select--sm"
                      value={loc}
                      aria-label={`Where ${c.name} work lives`}
                      onChange={(e) => {
                        const next = e.target.value as CourseWorkLocation
                        void api
                          .updateCourseMapEntry(c.id, {
                            location: next,
                            enabled: next !== 'in-person',
                            workLabel: next === 'dashboard' ? 'Portal Home' : next === 'in-person' ? 'Paused' : c.workLabel
                          })
                          .then(applyState)
                      }}
                    >
                      <option value="dashboard">Portal home page</option>
                      <option value="course-page">Class page</option>
                      <option value="external">Another site</option>
                      <option value="email">School email</option>
                      <option value="in-person">Don’t check</option>
                    </select>
                    <button
                      type="button"
                      className="af-btn af-btn--quiet af-btn--sm"
                      disabled={portalScanning || running || inspectingCourse === c.name}
                      title="Add slides, a syllabus or readings (.pdf, .docx, .pptx, .txt) — used when an assignment needs them"
                      onClick={() =>
                        void api.attachCourseNotes(c.name).then((res) => {
                          if (res?.state) applyState(res.state)
                        })
                      }
                    >
                      Add files
                    </button>
                    {!appBrowser && (
                      <button
                        type="button"
                        className="af-btn af-btn--quiet af-btn--sm"
                        disabled={portalScanning || running || inspectingCourse === c.name}
                        title="Use the tab open in your browser as this class’s link"
                        onClick={() => void api.updateCourseMapEntry(c.id, { attachActiveTab: true }).then(applyState)}
                      >
                        Use open tab
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn ap-icon-btn--danger"
                      title={`Remove ${c.name} and its tasks`}
                      aria-label={`Remove ${c.name}`}
                      onClick={() => void api.removeCourseMapEntry(c.id).then(applyState)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
