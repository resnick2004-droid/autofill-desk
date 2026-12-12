import { useEffect, useState } from 'react'
import type React from 'react'
import type { AutoFillOptionsPatch, AutoFillState, SchoolSignInPayload } from '@copilot/shared'

/** The state line the student reads at a glance. */
const SIGN_IN_LINE: Record<SchoolSignInPayload['state'], { tag: string; tone: 'ok' | 'warn' | '' }> = {
  'not-set-up': { tag: 'Not set up', tone: '' },
  'signed-out': { tag: 'Signed out', tone: 'warn' },
  'signed-in': { tag: 'Signed in', tone: 'ok' }
}

/** https only; a bare "portal.school.edu" gets https:// in front. Returns null when it isn't a web address. */
function cleanAddress(raw: string): string | null {
  const t = raw.trim()
  if (!t) return ''
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`
  try {
    const u = new URL(withScheme)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null
    return u.href
  } catch {
    return null
  }
}

/**
 * Settings → School and sign-in: which browser the app works in, the school portal's address, and the one-time
 * sign-in in AutoFill Desk's own window. The student signs in themselves; the app never asks for,
 * sees or saves a password.
 */
export function SchoolSignInCard({
  state,
  patchOptions
}: {
  state: AutoFillState
  patchOptions: (patch: AutoFillOptionsPatch) => Promise<void>
}): React.JSX.Element {
  const api = window.autofillApi!
  const [signIn, setSignIn] = useState<SchoolSignInPayload>(state.schoolSignIn)
  const [draft, setDraft] = useState(state.portalHomeUrl)
  const [error, setError] = useState('')
  const appBrowser = state.browserTransport === 'app-browser'

  useEffect(() => setSignIn(state.schoolSignIn), [state.schoolSignIn])
  useEffect(() => setDraft(state.portalHomeUrl), [state.portalHomeUrl])
  useEffect(() => api.onSchoolSignIn(setSignIn), [api])
  useEffect(() => {
    // Opening Settings with AutoFill Desk's browser chosen checks the sign-in once
    if (appBrowser && state.portalHomeUrl) void api.checkSchoolSignIn().then(setSignIn)
  }, [api, appBrowser, state.portalHomeUrl])

  const saveAddress = async (): Promise<boolean> => {
    const clean = cleanAddress(draft)
    if (clean === null) {
      setError('Enter your school portal’s address, starting with https://')
      return false
    }
    setError('')
    if (clean !== state.portalHomeUrl) await patchOptions({ portalHomeUrl: clean })
    return true
  }

  const signInNow = async (): Promise<void> => {
    if (!(await saveAddress())) return
    if (!cleanAddress(draft)) {
      setError('Enter your school portal’s address first.')
      return
    }
    const res = await api.signInToSchool()
    if (!res.ok) setError(res.error || 'The sign-in window could not be opened.')
  }

  const line = SIGN_IN_LINE[signIn.state]

  return (
    <>
      <div className="tier-grid" role="radiogroup" aria-label="Which browser the app uses">
        <button
          type="button"
          role="radio"
          aria-checked={!appBrowser}
          className={`tier-card ${!appBrowser ? 'is-active' : ''}`}
          onClick={() => void patchOptions({ browserTransport: 'student-browser' })}
        >
          <div className="tier-head">
            <strong>Use my own browser</strong>
          </div>
          <p>The app works in the browser you already use. Keep your school portal open in a tab, then check for new work.</p>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={appBrowser}
          className={`tier-card ${appBrowser ? 'is-active' : ''}`}
          onClick={() => void patchOptions({ browserTransport: 'app-browser' })}
        >
          <div className="tier-head">
            <strong>Use AutoFill Desk’s browser</strong>
            {appBrowser && (
              <span className={`chip ${line.tone === 'ok' ? 'chip--ok' : line.tone === 'warn' ? 'chip--warn' : ''}`}>
                {signIn.checking ? 'Checking…' : line.tag}
              </span>
            )}
          </div>
          <p>Sign in to your school once here. After that the app checks for work and starts tasks without any tab of yours open.</p>
        </button>
      </div>

      {appBrowser && (
        <>
          <form
            className="af-inline"
            onSubmit={(e) => {
              e.preventDefault()
              void saveAddress()
            }}
          >
            <input
              className="af-input"
              type="url"
              placeholder="School portal address, e.g. https://portal.yourschool.edu"
              aria-label="School portal address"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void saveAddress()}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="button" className="af-btn af-btn--primary" onClick={() => void signInNow()}>
              Sign in to your school
            </button>
          </form>
          {error && <p className="af-error">{error}</p>}
          <p className="af-hint">
            {signIn.state === 'signed-in'
              ? 'You’re signed in. The app opens your school portal in the background when it checks for work.'
              : signIn.state === 'signed-out'
                ? 'Sign in to your school to continue — a window opens and you sign in there yourself.'
                : 'Add your school portal’s address, then sign in once.'}{' '}
            The app never asks for, sees or saves your password.
          </p>
        </>
      )}
    </>
  )
}
