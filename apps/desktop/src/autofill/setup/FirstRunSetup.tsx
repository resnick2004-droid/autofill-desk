import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import type {
  AutoFillOptionsPatch,
  AutoFillProgressPayload,
  AutoFillState,
  DiscoveredClassCandidate,
  PortalMissionPlan,
  SchoolSignInPayload
} from '@copilot/shared'
import { Chip } from '../components/UiPrimitives'
import { useTick } from '../components/ProblemNotice'
import { describeWhere, formatElapsed } from '../progress-words'
import {
  AI_STEP_WORDS,
  NO_AI_WORDS,
  SETUP_STEPS,
  SETUP_STEP_TITLES,
  checkSchoolAddress,
  isNewInstall,
  previousStep,
  setupDone,
  setupFactsOf,
  setupStepOf,
  shownStep,
  skipsSignIn,
  stepNumber,
  type SetupStep
} from './setup-model'
import './setup.css'

/**
 * Whether Today shows the first-run setup: on a new install (no classes, no checklist), and from
 * then until the setup has produced a checklist — saved classes appear in the middle of mapping, and
 * the setup stays on screen through it. Closing the app forgets nothing: the step is derived again.
 */
export function useFirstRunGate(state: AutoFillState | null, mission: PortalMissionPlan | null, working: boolean): boolean {
  const facts = state ? setupFactsOf(state, mission) : null
  const isNew = facts ? isNewInstall(facts) : false
  const done = facts ? setupDone(facts, working) : false
  const [latched, setLatched] = useState(false)
  useEffect(() => {
    if (isNew) setLatched(true)
    else if (done) setLatched(false)
  }, [isNew, done])
  return isNew || (latched && !done)
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export interface FirstRunSetupProps {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  progress: AutoFillProgressPayload
  noKey: boolean
  portalScanning: boolean
  setPortalScanning: (v: boolean) => void
  classCandidates: DiscoveredClassCandidate[] | null
  setClassCandidates: React.Dispatch<React.SetStateAction<DiscoveredClassCandidate[] | null>>
  patchOptions: (patch: AutoFillOptionsPatch) => Promise<void>
}

/**
 * First run in four steps (polish plan C3, plus the AI step): your school → sign in → connect the AI
 * → finding your classes and what is due. Uses the same machinery as Settings → School and sign-in (the saved portal address, the
 * app browser's sign-in window and the sign-in state the main process reports) and the same calls as
 * Today (find classes, map the chosen ones). Ends on Today with a real list.
 */
export function FirstRunSetup(props: FirstRunSetupProps): React.JSX.Element {
  const {
    state,
    mission,
    setMission,
    applyState,
    progress,
    noKey,
    portalScanning,
    setPortalScanning,
    classCandidates,
    setClassCandidates,
    patchOptions
  } = props
  const api = window.autofillApi!
  const appBrowser = !skipsSignIn(state.browserTransport)

  const [signIn, setSignIn] = useState<SchoolSignInPayload>(state.schoolSignIn)
  useEffect(() => setSignIn(state.schoolSignIn), [state.schoolSignIn])
  useEffect(() => api.onSchoolSignIn(setSignIn), [api])

  const [aiSkipped, setAiSkipped] = useState(false)
  const facts = setupFactsOf(state, mission, signIn.state, aiSkipped)
  const derived = setupStepOf(facts)
  const [backTo, setBackTo] = useState<SetupStep | null>(null)
  const step = shownStep(derived, backTo, state.browserTransport)

  const [address, setAddress] = useState(state.portalHomeUrl)
  const [addressError, setAddressError] = useState('')
  const [error, setError] = useState('')
  useEffect(() => setAddress(state.portalHomeUrl), [state.portalHomeUrl])

  const working = portalScanning || progress.active
  const now = useTick(working)

  // Reaching the sign-in step checks the sign-in once (as Settings does)
  useEffect(() => {
    if (step === 'sign-in' && state.portalHomeUrl) void api.checkSchoolSignIn().then(setSignIn)
  }, [api, step, state.portalHomeUrl])

  const [keyDraft, setKeyDraft] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyResult, setKeyResult] = useState<{ saved: boolean; message: string } | null>(null)
  // The verdict on a kept key, shown on the step the student lands on (the AI step is already gone)
  const [keptVerdict, setKeptVerdict] = useState<{ works: boolean; message: string } | null>(null)

  // ---------------------------------------------------------------- actions

  const connectAi = async (): Promise<void> => {
    if (!keyDraft.trim()) return
    setKeyBusy(true)
    setKeyResult(null)
    try {
      const res = await api.connectAiKey(keyDraft)
      setKeyResult({ saved: res.saved, message: res.message })
      if (res.saved) {
        setKeyDraft('')
        setShowKey(false)
        setAiSkipped(false)
        setBackTo(null)
        setKeptVerdict({ works: res.works, message: res.message })
        applyState(res.state)
        // A student who skipped the step is already on the next one, so nothing else starts the search;
        // a key that did not answer (over its limit) leaves the search to the student's button
        if (aiSkipped && res.works && !classCandidates && !working) void findClasses()
      }
    } finally {
      setKeyBusy(false)
    }
  }

  const saveSchool = async (): Promise<void> => {
    const checked = checkSchoolAddress(address)
    if (!checked.ok) {
      setAddressError(checked.error)
      return
    }
    setAddressError('')
    if (checked.url !== state.portalHomeUrl) await patchOptions({ portalHomeUrl: checked.url })
    setBackTo(null)
  }

  const signInNow = async (): Promise<void> => {
    setError('')
    const res = await api.signInToSchool()
    if (!res.ok) setError(res.error || 'The sign-in window could not be opened.')
  }

  const findClasses = async (): Promise<void> => {
    setPortalScanning(true)
    setError('')
    try {
      const res = await api.discoverClasses()
      if (!res.ok) {
        setError(res.error || 'The app could not find your classes.')
        return
      }
      if (res.candidates.length === 0) {
        setError('No classes were found there. Open your school portal’s home page, then try again.')
        return
      }
      setClassCandidates(res.candidates)
    } finally {
      setPortalScanning(false)
    }
  }

  const useClasses = async (selected: DiscoveredClassCandidate[]): Promise<void> => {
    setPortalScanning(true)
    setError('')
    try {
      const res = await api.mapClasses(selected)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (res.ok) setClassCandidates(null)
      else setError(res.error || 'The app could not read what is due.')
    } finally {
      setPortalScanning(false)
    }
  }

  // Signing in finishes step 2 by itself, and step 3 then starts by itself
  const lastDerived = useRef(derived)
  useEffect(() => {
    const was = lastDerived.current
    lastDerived.current = derived
    if ((was === 'sign-in' || was === 'connect-ai') && derived === 'find-work' && !backTo && !noKey && !working && !classCandidates && keptVerdict?.works !== false) void findClasses()
  }, [derived]) // only the step changing starts it

  const back = (): void => {
    const prev = previousStep(step, state.browserTransport)
    if (!prev) return
    setError('')
    setKeptVerdict(null)
    setClassCandidates(null)
    setBackTo(prev)
  }

  const forward = (): void => {
    setError('')
    setBackTo(null)
  }

  // ---------------------------------------------------------------- pieces

  const host = hostOf(state.portalHomeUrl)

  const stepper = (
    <ol className="setup-steps" aria-label="Setup steps">
      {SETUP_STEPS.map((s) => {
        const n = stepNumber(s)
        const aiLeftOut = s === 'connect-ai' && aiSkipped && !facts.hasKey
        const skipped = (s === 'sign-in' && !appBrowser) || (aiLeftOut && s !== step)
        const status = s === step ? 'current' : skipped ? 'skipped' : n < stepNumber(step) ? 'done' : 'upcoming'
        return (
          <li key={s} className={`setup-step is-${status}`} aria-current={s === step ? 'step' : undefined}>
            <span className="setup-step-num" aria-hidden="true">
              {status === 'done' ? '✓' : status === 'skipped' ? '–' : n}
            </span>
            <span className="setup-step-text">
              <span className="setup-step-title">{SETUP_STEP_TITLES[s]}</span>
              {skipped && <span className="setup-step-note">{aiLeftOut ? 'Skipped for now' : 'Not needed with your own browser'}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )

  const footer = (extra?: React.ReactNode): React.JSX.Element => (
    <div className="setup-foot">
      {previousStep(step, state.browserTransport) ? (
        <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={working} onClick={back}>
          Back
        </button>
      ) : (
        <span />
      )}
      {extra}
    </div>
  )

  const renderSchool = (): React.JSX.Element => (
    <section className="bento-card setup-card" aria-labelledby="setup-step-title">
      <h2 id="setup-step-title">Your school</h2>
      <p className="setup-lead">Paste the address of your school portal: the page where you see your classes.</p>
      <form
        className="setup-field"
        onSubmit={(e) => {
          e.preventDefault()
          void saveSchool()
        }}
      >
        <input
          className="af-input"
          type="text"
          inputMode="url"
          aria-label="School portal address"
          aria-invalid={Boolean(addressError)}
          aria-describedby={addressError ? 'setup-address-error' : 'setup-address-hint'}
          placeholder="portal.yourschool.edu"
          value={address}
          onChange={(e) => {
            setAddress(e.target.value)
            if (addressError) setAddressError('')
          }}
          autoComplete="off"
          spellCheck={false}
          autoFocus
        />
        <button type="submit" className="af-btn af-btn--primary">
          Continue
        </button>
      </form>
      {addressError ? (
        <p className="af-error" id="setup-address-error" role="alert">
          {addressError}
        </p>
      ) : (
        <p className="af-hint" id="setup-address-hint">
          Open your school portal in your browser and copy the address from the top of the window.
        </p>
      )}
      {footer(
        derived !== 'school' && backTo ? (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={forward}>
            Keep {host}
          </button>
        ) : undefined
      )}
    </section>
  )

  const renderSignIn = (): React.JSX.Element => (
    <section className="bento-card setup-card" aria-labelledby="setup-step-title">
      <div className="setup-card-head">
        <h2 id="setup-step-title">Sign in</h2>
        <Chip tone={signIn.state === 'signed-in' ? 'ok' : 'warn'}>
          {signIn.checking ? 'Checking…' : signIn.state === 'signed-in' ? 'Signed in' : 'Signed out'}
        </Chip>
      </div>
      <p className="setup-lead">
        Sign in to <strong>{host}</strong> in the window that opens, the way you always do. This step finishes by
        itself once you’re in.
      </p>
      <div className="setup-field">
        <button type="button" className="af-btn af-btn--primary" onClick={() => void signInNow()}>
          Sign in to your school
        </button>
      </div>
      <p className="af-hint">You type your password on your school’s own page; the app never sees it.</p>
      {error && (
        <p className="af-error" role="alert">
          {error}
        </p>
      )}
      {footer(
        <button
          type="button"
          className="af-link-btn af-link--muted"
          onClick={() => void patchOptions({ browserTransport: 'student-browser' })}
        >
          Use my own browser instead
        </button>
      )}
    </section>
  )

  const renderConnectAi = (): React.JSX.Element => (
    <section className="bento-card setup-card" aria-labelledby="setup-step-title">
      <div className="setup-card-head">
        <h2 id="setup-step-title">Connect the AI</h2>
        {state.apiKey.source !== 'none' && <Chip tone="ok">Connected</Chip>}
      </div>
      <p className="setup-lead">
        {AI_STEP_WORDS.does} {AI_STEP_WORDS.free}
      </p>
      <ol className="setup-ai-steps">
        <li>
          <span>Get your free key. Sign in with any Google account and press Create key.</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openFreeKeyPage()}>
            Open the free key page
          </button>
        </li>
        <li>
          <span>Paste the key here. The app tests it before it keeps it.</span>
          <form
            className="setup-field"
            onSubmit={(e) => {
              e.preventDefault()
              void connectAi()
            }}
          >
            <input
              className="af-input"
              type={showKey ? 'text' : 'password'}
              aria-label="Your free key"
              aria-describedby="setup-key-result"
              placeholder={state.apiKey.source === 'none' ? 'Paste your key' : 'Paste a new key to replace it'}
              value={keyDraft}
              onChange={(e) => {
                setKeyDraft(e.target.value)
                if (keyResult) setKeyResult(null)
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className="af-btn af-btn--quiet" onClick={() => setShowKey((v) => !v)}>
              {showKey ? 'Hide' : 'Show'}
            </button>
            <button type="submit" className="af-btn af-btn--primary" disabled={keyBusy || !keyDraft.trim()}>
              {keyBusy ? 'Testing…' : 'Test the key'}
            </button>
          </form>
        </li>
      </ol>
      <p
        id="setup-key-result"
        className={keyResult ? (keyResult.saved ? 'af-hint' : 'af-error') : 'af-hint'}
        role={keyResult && !keyResult.saved ? 'alert' : 'status'}
      >
        {keyResult ? keyResult.message : AI_STEP_WORDS.perDay}
      </p>
      {footer(
        state.apiKey.source !== 'none' && derived !== 'connect-ai' && backTo ? (
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={forward}>
            Keep my key
          </button>
        ) : (
          <button
            type="button"
            className="af-link-btn af-link--muted"
            onClick={() => {
              setAiSkipped(true)
              setBackTo(null)
            }}
          >
            Skip for now
          </button>
        )
      )}
    </section>
  )

  const renderProgress = (): React.JSX.Element => {
    const where = progress.active ? progress.where : undefined
    const w = where ? describeWhere(where) : null
    const stepWords = w?.step || progress.title || 'Finding your classes'
    const detail = w ? [w.item && !w.heading.includes(w.item) ? `“${w.item}”` : '', ...w.counts].filter(Boolean).join(' · ') : progress.detail
    const fraction = w?.fraction ?? (progress.total > 0 ? Math.min(1, progress.completed / progress.total) : null)
    return (
      <div className="progress-panel" role="status" aria-live="polite">
        <div className="progress-top">
          <div className="progress-copy">
            {w?.heading && <span className="progress-where">{w.heading}</span>}
            <span className="progress-step">
              {stepWords}
              {detail ? <span className="progress-detail"> — {detail}</span> : null}
            </span>
            {w?.slow && <span className="progress-slow">{w.slow}</span>}
          </div>
          <button type="button" className="af-btn af-btn--sm af-btn--danger" onClick={() => void api.stopRun()}>
            Stop
          </button>
        </div>
        <div className="progress-foot">
          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={fraction !== null ? Math.round(fraction * 100) : undefined}
          >
            <div
              className={`progress-fill ${fraction === null ? 'is-indeterminate' : ''}`}
              style={fraction !== null ? { width: `${Math.max(2, Math.round(fraction * 100))}%` } : undefined}
            />
          </div>
          {w?.since && <span className="progress-time">{formatElapsed(now - w.since)} so far</span>}
        </div>
      </div>
    )
  }

  const renderFindWork = (): React.JSX.Element => {
    const picking = Boolean(classCandidates) && !working
    const mapping = working && Boolean(classCandidates)
    const phase = mapping || (working && facts.classCount > 0) ? 2 : picking ? 1 : 0
    const phases = ['Find your classes', 'Choose this term’s classes', 'Read what is due in each']
    const chosen = (classCandidates ?? []).filter((c) => c.selected).length
    return (
      <section className="bento-card setup-card" aria-labelledby="setup-step-title">
        <h2 id="setup-step-title">Finding your classes and what is due</h2>
        <ol className="setup-phases">
          {phases.map((label, i) => (
            <li key={label} className={i < phase ? 'is-done' : i === phase ? 'is-current' : ''}>
              <span aria-hidden="true">{i < phase ? '✓' : '·'}</span> {label}
            </li>
          ))}
        </ol>

        {keptVerdict && (
          <p className={keptVerdict.works ? 'af-hint' : 'af-error'} role="status">
            {keptVerdict.message}
          </p>
        )}

        {working && renderProgress()}

        {picking && classCandidates && (
          <>
            <p className="setup-lead">This term’s classes are checked. Uncheck any the app should leave alone.</p>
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
          </>
        )}

        {!working && !picking && noKey && <p className="setup-lead">{NO_AI_WORDS.sentence}</p>}
        {!working && !picking && !noKey && (
          <p className="setup-lead">
            {appBrowser
              ? `The app opens ${host} in the background, finds this term’s classes, then reads what is due in each.`
              : `Open ${host} in your browser and leave it open. The app finds this term’s classes there, then reads what is due in each.`}
          </p>
        )}

        {error && (
          <p className="af-error" role="alert">
            {error}
          </p>
        )}

        {footer(
          working ? undefined : picking ? (
            <div className="page-actions">
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void findClasses()}>
                Find again
              </button>
              <button
                type="button"
                className="af-btn af-btn--primary"
                disabled={chosen === 0}
                onClick={() => void useClasses(classCandidates!)}
              >
                {chosen === 1 ? 'Use this class' : `Use these ${chosen} classes`}
              </button>
            </div>
          ) : (
            <div className="page-actions">
              {!noKey && !appBrowser && state.portalHomeUrl && (
                <button type="button" className="af-link-btn" onClick={() => void api.openPortalUrl(state.portalHomeUrl)}>
                  Open {host} ↗
                </button>
              )}
              {noKey ? (
                <button
                  type="button"
                  className="af-btn af-btn--primary"
                  onClick={() => {
                    setError('')
                    setBackTo('connect-ai')
                  }}
                >
                  {NO_AI_WORDS.button}
                </button>
              ) : (
                <button type="button" className="af-btn af-btn--primary" onClick={() => void findClasses()}>
                  Find my classes
                </button>
              )}
            </div>
          )
        )}
      </section>
    )
  }

  return (
    <div className="dash-page v2-page setup-page">
      <header className="dash-page-head">
        <div>
          <h1>Set up AutoFill Desk</h1>
          <p className="today-summary">
            Step {stepNumber(step)} of {SETUP_STEPS.length} · {SETUP_STEP_TITLES[step]}
          </p>
        </div>
      </header>

      {/* Two columns on a wide window: the steps on the left, the step being done on the right */}
      <div className="setup-layout">
        <aside className="bento-card setup-steps-card" aria-label="Setup progress">
          {stepper}
        </aside>
        <div className="setup-main">
          {step === 'school' && renderSchool()}
          {step === 'sign-in' && renderSignIn()}
          {step === 'connect-ai' && renderConnectAi()}
          {step === 'find-work' && renderFindWork()}
        </div>
      </div>
    </div>
  )
}
