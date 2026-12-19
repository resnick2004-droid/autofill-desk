import type { AutoFillState, BrowserTransport, PortalMissionPlan, SchoolSignInState } from '@copilot/shared'

/**
 * First run in three steps (polish plan C3): your school → sign in → finding your classes and what
 * is due. The step is always derived from what the app already knows (the saved portal address, the
 * sign-in state the main process reports, the saved classes and checklist); no wizard position is
 * stored, so closing and reopening the app resumes at the right step. Pure.
 */

export type SetupStep = 'school' | 'sign-in' | 'find-work'

export const SETUP_STEPS: SetupStep[] = ['school', 'sign-in', 'find-work']

export const SETUP_STEP_TITLES: Record<SetupStep, string> = {
  school: 'Your school',
  'sign-in': 'Sign in',
  'find-work': 'Finding your classes and what is due'
}

export interface SetupFacts {
  browserTransport: BrowserTransport
  portalHomeUrl: string
  signIn: SchoolSignInState
  /** Classes the app has saved */
  classCount: number
  /** A checklist exists (even an empty one) */
  hasChecklist: boolean
}

export function setupFactsOf(state: AutoFillState, mission: PortalMissionPlan | null, signIn?: SchoolSignInState): SetupFacts {
  return {
    browserTransport: state.browserTransport,
    portalHomeUrl: state.portalHomeUrl,
    signIn: signIn ?? state.schoolSignIn.state,
    classCount: state.courseMap.length,
    hasChecklist: mission !== null
  }
}

/** A new install: no classes saved and no checklist yet. Anyone past that never sees the setup. */
export function isNewInstall(f: SetupFacts): boolean {
  return f.classCount === 0 && !f.hasChecklist
}

/** Students on their own browser skip signing in here: their open portal tab is the session. */
export function skipsSignIn(transport: BrowserTransport): boolean {
  return transport !== 'app-browser'
}

/** The step the student is on, from the facts alone */
export function setupStepOf(f: SetupFacts): SetupStep {
  if (!f.portalHomeUrl) return 'school'
  if (!skipsSignIn(f.browserTransport) && f.signIn !== 'signed-in') return 'sign-in'
  return 'find-work'
}

/** The checklist is there: the setup hands over to Today */
export function setupDone(f: SetupFacts, working: boolean): boolean {
  return f.classCount > 0 && f.hasChecklist && !working
}

/** "Step 2 of 3" (always out of three; a skipped sign-in still counts as a step done) */
export function stepNumber(step: SetupStep): number {
  return SETUP_STEPS.indexOf(step) + 1
}

/**
 * The step shown: the derived one, or an earlier one the student went back to. Going back never
 * passes the derived step, and a skipped sign-in step is never shown.
 */
export function shownStep(derived: SetupStep, backTo: SetupStep | null, transport: BrowserTransport): SetupStep {
  if (!backTo) return derived
  const target = backTo === 'sign-in' && skipsSignIn(transport) ? 'school' : backTo
  return stepNumber(target) < stepNumber(derived) ? target : derived
}

/** The step before this one, for Back (null on the first) */
export function previousStep(step: SetupStep, transport: BrowserTransport): SetupStep | null {
  if (step === 'find-work') return skipsSignIn(transport) ? 'school' : 'sign-in'
  if (step === 'sign-in') return 'school'
  return null
}

export type AddressCheck = { ok: true; url: string } | { ok: false; error: string }

/**
 * The portal address the student pasted: a bare host gets https:// in front. Same rule as the main
 * process (browser/app-browser-start.ts `normalizePortalHomeUrl`): https only, a host with a dot
 * (or localhost), no user name or password. Says plainly what is wrong otherwise.
 */
export function checkSchoolAddress(raw: string): AddressCheck {
  const t = (raw || '').trim()
  if (!t) return { ok: false, error: 'Paste your school portal’s address first.' }
  if (/\s/.test(t)) {
    return { ok: false, error: 'That isn’t a web address. Copy it from your browser’s address bar, for example portal.yourschool.edu.' }
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(t)
  if (/^http:/i.test(t)) {
    return { ok: false, error: 'That address starts with http://. Use your portal’s https:// address.' }
  }
  let u: URL
  try {
    u = new URL(hasScheme ? t : `https://${t}`)
  } catch {
    return { ok: false, error: 'That isn’t a web address. Copy it from your browser’s address bar, for example portal.yourschool.edu.' }
  }
  if (u.protocol !== 'https:') {
    return { ok: false, error: 'That isn’t a web address. Copy it from your browser’s address bar, for example portal.yourschool.edu.' }
  }
  if (u.username || u.password) return { ok: false, error: 'Leave your user name and password out of the address.' }
  if (!u.hostname || (!u.hostname.includes('.') && u.hostname !== 'localhost')) {
    return { ok: false, error: 'That isn’t a full web address. It should look like portal.yourschool.edu.' }
  }
  return { ok: true, url: u.href }
}
