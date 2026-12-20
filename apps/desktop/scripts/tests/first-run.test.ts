/**
 * First run and problem states (polish plan C3, C9): the setup step derived from what the app knows
 * (never a stored wizard position), the portal address check, Back, and the gate that hands over to
 * Today; then each problem state's one sentence and one button, derived only from what the main
 * process reports. Pure renderer models; zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { PORTAL_UNCHECKED_ITEM_TYPE, type AutoFillAttentionItem } from '@copilot/shared'
import {
  checkSchoolAddress,
  isNewInstall,
  previousStep,
  setupDone,
  setupStepOf,
  shownStep,
  stepNumber,
  type SetupFacts
} from '../../src/autofill/setup/setup-model'
import { joinNames, problemsOf, waitWords, PROBLEM_ACTION_LABELS } from '../../src/autofill/components/problem-states'
import { ProgressPosition } from '../../electron/services/autofill/progress-position'
import type { TestSuite } from './suites'

const fresh: SetupFacts = {
  browserTransport: 'app-browser',
  portalHomeUrl: '',
  signIn: 'not-set-up',
  hasKey: false,
  aiSkipped: false,
  classCount: 0,
  hasChecklist: false
}

function setupSteps(): void {
  // A new install starts at "Your school", whichever browser
  assert.equal(isNewInstall(fresh), true)
  assert.equal(setupStepOf(fresh), 'school')
  assert.equal(setupStepOf({ ...fresh, browserTransport: 'student-browser' }), 'school')

  // App's own browser: an address and signed out → Sign in; signed in → finding the work
  const addressed = { ...fresh, portalHomeUrl: 'https://lms.example.edu/', signIn: 'signed-out' as const }
  assert.equal(setupStepOf(addressed), 'sign-in')
  const signedIn = { ...addressed, signIn: 'signed-in' as const }
  // Signed in with no AI key yet: the AI step comes before finding the work
  assert.equal(setupStepOf(signedIn), 'connect-ai')
  assert.equal(setupStepOf({ ...signedIn, hasKey: true }), 'find-work')

  // Skipping the AI step moves on with no key; the skip never saves one
  assert.equal(setupStepOf({ ...signedIn, aiSkipped: true }), 'find-work')
  assert.equal(setupStepOf({ ...signedIn, aiSkipped: true }) === 'find-work' && !signedIn.hasKey, true)
  // A saved key shows no AI step whatever the skip flag says, and a later sign-out still comes first
  assert.equal(setupStepOf({ ...signedIn, hasKey: true, aiSkipped: true }), 'find-work')
  assert.equal(setupStepOf({ ...addressed, aiSkipped: true }), 'sign-in')

  // Own browser: the open portal tab is the session, so step 2 is skipped (the AI step is not)
  const ownBrowser = { ...addressed, browserTransport: 'student-browser' as const }
  assert.equal(setupStepOf(ownBrowser), 'connect-ai')
  assert.equal(setupStepOf({ ...ownBrowser, hasKey: true }), 'find-work')

  // Reopening the app resumes from the facts alone (no stored position): same facts, same step
  assert.equal(setupStepOf({ ...addressed }), setupStepOf(JSON.parse(JSON.stringify(addressed)) as SetupFacts))

  // Classes saved or a checklist kept: not a new install, the setup is not shown
  assert.equal(isNewInstall({ ...addressed, classCount: 3 }), false)
  assert.equal(isNewInstall({ ...addressed, hasChecklist: true }), false)

  // Done only with classes and a checklist and nothing still running
  assert.equal(setupDone({ ...addressed, signIn: 'signed-in', classCount: 4, hasChecklist: true }, false), true)
  assert.equal(setupDone({ ...addressed, signIn: 'signed-in', classCount: 4, hasChecklist: true }, true), false)
  assert.equal(setupDone({ ...addressed, signIn: 'signed-in', classCount: 4, hasChecklist: false }, false), false)

  // Step numbers are out of four; Back goes one step back and never past the derived step
  assert.deepEqual(['school', 'sign-in', 'connect-ai', 'find-work'].map((s) => stepNumber(s as never)), [1, 2, 3, 4])
  assert.equal(previousStep('find-work', 'app-browser'), 'connect-ai')
  assert.equal(previousStep('connect-ai', 'app-browser'), 'sign-in')
  assert.equal(previousStep('connect-ai', 'student-browser'), 'school')
  assert.equal(previousStep('sign-in', 'app-browser'), 'school')
  // The skip's one button goes back to the AI step, which a skip has already passed
  assert.equal(shownStep('find-work', 'connect-ai', 'app-browser'), 'connect-ai')
  assert.equal(previousStep('school', 'app-browser'), null)
  assert.equal(shownStep('find-work', 'school', 'app-browser'), 'school')
  assert.equal(shownStep('find-work', 'sign-in', 'app-browser'), 'sign-in')
  assert.equal(shownStep('sign-in', 'find-work', 'app-browser'), 'sign-in', 'going back never jumps ahead')
  assert.equal(shownStep('find-work', 'sign-in', 'student-browser'), 'school', 'a skipped step is never shown')
  assert.equal(shownStep('school', null, 'app-browser'), 'school')
}

function addressCheck(): void {
  // A bare host gets https:// in front; a path is kept
  assert.deepEqual(checkSchoolAddress('lms.example.edu'), { ok: true, url: 'https://lms.example.edu/' })
  assert.deepEqual(checkSchoolAddress('  https://lms.example.edu/d2l/home  '), { ok: true, url: 'https://lms.example.edu/d2l/home' })
  assert.deepEqual(checkSchoolAddress('localhost'), { ok: true, url: 'https://localhost/' })
  // Not an address: said plainly, never saved
  const notOk = (raw: string, words: RegExp): void => {
    const r = checkSchoolAddress(raw)
    assert.equal(r.ok, false, raw)
    if (!r.ok) assert.match(r.error, words, raw)
  }
  notOk('', /Paste/)
  notOk('my school', /isn’t a web address/)
  notOk('lamaku', /full web address/)
  notOk('http://lms.example.edu', /https:\/\//)
  notOk('ftp://lms.example.edu', /isn’t a web address/)
  notOk('https://me:pw@lms.example.edu', /user name and password/)
}

const item = (p: Partial<AutoFillAttentionItem> & Pick<AutoFillAttentionItem, 'id' | 'title'>): AutoFillAttentionItem => ({
  course: 'ECON 320',
  itemType: 'Assignment',
  status: 'pending',
  ...p
})

/** One sentence: one final full stop, no line breaks */
function oneSentence(s: string): void {
  assert.ok(/[.]$/.test(s), `ends with a full stop: ${s}`)
  assert.equal(s.split(/(?<=[.!?])\s+(?=[A-Z“])/).length, 1, `one sentence: ${s}`)
  assert.ok(!/\n/.test(s))
}

function problemStates(): void {
  const now = 1_000_000

  // Nothing wrong: nothing shown
  assert.deepEqual(problemsOf({ signedOut: false, running: false, items: [item({ id: 'a', title: 'Quiz 1' })], now }), [])

  // Signed out → Sign in
  const [out] = problemsOf({ signedOut: true, school: 'lms.example.edu', running: false, items: [], now })
  assert.equal(out.kind, 'signed-out')
  assert.equal(out.action, 'sign-in')
  assert.equal(out.sentence, 'You’re signed out of lms.example.edu, so the app can’t check for work or start tasks until you sign in again.')
  oneSentence(out.sentence)

  // Rate-limit pause → says it resumes by itself, and when; Stop. Only while running.
  const where = { step: 'waiting' as const, slowBecause: 'rate-limit' as const, resumesAt: now + 42_000 }
  const [pause] = problemsOf({ signedOut: false, running: true, where, items: [], now })
  assert.equal(pause.kind, 'rate-limit')
  assert.equal(pause.action, 'stop')
  assert.equal(pause.sentence, 'Paused because the free engine asked the app to slow down; it resumes by itself in 42 s.')
  oneSentence(pause.sentence)
  assert.match(problemsOf({ signedOut: false, running: true, where: { ...where, resumesAt: undefined }, items: [], now })[0].sentence, /in a moment\.$/)
  assert.deepEqual(problemsOf({ signedOut: false, running: false, where, items: [], now }), [], 'no pause when nothing runs')
  assert.deepEqual(
    problemsOf({ signedOut: false, running: true, where: { step: 'waiting', slowBecause: 'scanned-pages' }, items: [], now }),
    [],
    'a slow step that is not a rate limit is progress, not a problem'
  )

  // A class that could not be checked → which class; Check again
  const unchecked = item({ id: 'uc', title: 'Could not check ECON 320', itemType: PORTAL_UNCHECKED_ITEM_TYPE, sourceName: 'ECON 320' })
  const [uc] = problemsOf({ signedOut: false, running: false, items: [unchecked], now })
  assert.equal(uc.kind, 'unchecked')
  assert.equal(uc.action, 'check-again')
  assert.equal(uc.sentence, 'ECON 320 could not be checked, so its work is missing from this list.')
  oneSentence(uc.sentence)
  // An outside tool is named with its class; several classes are listed
  const tool = item({ id: 'uc2', title: 'Could not check', course: 'BIO 101', itemType: PORTAL_UNCHECKED_ITEM_TYPE, sourceName: 'WebAssign' })
  assert.equal(
    problemsOf({ signedOut: false, running: false, items: [unchecked, tool], now })[0].sentence,
    'ECON 320 and BIO 101 (WebAssign) could not be checked, so their work is missing from this list.'
  )
  assert.deepEqual(problemsOf({ signedOut: false, running: false, items: [{ ...unchecked, status: 'completed' }], now }), [], 'a handled alert is gone')

  // A question the app needs → Type the question, on that task
  const asking = item({ id: 'q', title: 'Week 5 Discussion', status: 'flagged', questionNeeded: { where: 'the class Padlet board' } })
  const [q] = problemsOf({ signedOut: false, running: false, items: [asking], now })
  assert.equal(q.kind, 'question')
  assert.equal(q.action, 'type-question')
  assert.equal(q.itemId, 'q')
  assert.equal(
    q.sentence,
    '“Week 5 Discussion” needs its question from you before the app can write it: the question is on the class Padlet board, which the app could not read.'
  )
  oneSentence(q.sentence)
  assert.deepEqual(problemsOf({ signedOut: false, running: false, items: [{ ...asking, studentQuestion: 'What is X?' }], now }), [], 'answered')

  // A pop-up froze a tab → says what to click; Try again on that task
  const frozen = item({ id: 'f', title: 'Quiz 3', status: 'flagged', pagePopupBlocked: { tab: 'Quiz 3 - Attempt', answeredOn: 'browser' } })
  const [fz] = problemsOf({ signedOut: false, running: false, items: [frozen], now })
  assert.equal(fz.kind, 'frozen-tab')
  assert.equal(fz.action, 'retry-task')
  assert.equal(fz.itemId, 'f')
  assert.equal(fz.sentence, 'A pop-up froze the “Quiz 3 - Attempt” tab: click Leave or Cancel in that tab yourself, then try “Quiz 3” again.')
  oneSentence(fz.sentence)
  const onBar = problemsOf({ signedOut: false, running: false, items: [{ ...frozen, pagePopupBlocked: { tab: 'Quiz 3', answeredOn: 'status-bar' } }], now })[0]
  assert.match(onBar.sentence, /answer its pop-up on the status bar/)
  oneSentence(onBar.sentence)
  assert.deepEqual(problemsOf({ signedOut: false, running: false, items: [{ ...frozen, status: 'pending' }], now }), [], 'queued again')

  // All at once: one of each kind, most urgent first, each with exactly one button
  const all = problemsOf({ signedOut: true, running: true, where, items: [unchecked, asking, frozen], now })
  assert.deepEqual(all.map((p) => p.kind), ['frozen-tab', 'signed-out', 'rate-limit', 'question', 'unchecked'])
  for (const p of all) assert.ok(PROBLEM_ACTION_LABELS[p.action], p.kind)

  assert.equal(waitWords(42_000), '42 s')
  assert.equal(waitWords(125_000), '3 min')
  assert.equal(joinNames(['A', 'B', 'C', 'D']), 'A, B and 2 more')
}

function pauseCarriesResumeTime(): void {
  // The main process says when a rate-limit pause ends (AutoFillProgressWhere.resumesAt)
  let t = 5_000
  const pos = new ProgressPosition(() => t)
  pos.startSweep()
  pos.step('waiting', { slowBecause: 'rate-limit', resumesAt: t + 30_000 })
  assert.equal(pos.current()?.resumesAt, 35_000)
  t += 1000
  pos.step('finding-work')
  assert.equal(pos.current()?.resumesAt, undefined, 'a new step forgets the pause')
}

export const suite: TestSuite = {
  name: 'First run and problem states (setup step from state; one sentence and one button per problem)',
  run: async (c) => {
    c.step?.('setup step derivation')
    setupSteps()
    c.step?.('portal address check')
    addressCheck()
    c.step?.('problem sentences')
    problemStates()
    c.step?.('pause resume time')
    pauseCarriesResumeTime()
  }
}
