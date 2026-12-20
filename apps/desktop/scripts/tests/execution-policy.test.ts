/**
 * Execution policy (policy/execution-policy.ts; roadmap A6, gates half): the mode table cell by cell,
 * the click gate per mode (persist, editor reveal, payment), the test-build floor, and invented pages
 * in a hidden window walked through the same page scripts the run uses — extractor, action map,
 * step navigation, dom-writer, autosave probe, prepared-answers file — in every mode:
 *
 *  - Review first and Prepare only never click a persist control and never type into a page that
 *    saves as you type; Prepare only types into nothing and produces the prepared-answers file.
 *  - A checkout page (card fields with standard `autocomplete` payment tokens, a "Complete purchase"
 *    button) in ALL FOUR modes: nothing typed into the card fields, the button never clicked, the task
 *    flagged with the plain note that paying is left to the student.
 *
 * The controller's own run of these modes is measured by the synthetic eval (Review first and
 * Prepare only cases); submit modes are never run against anything but invented pages here, and
 * AUTOFILL_DEV_ALLOW_SUBMIT is never set. Zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { PortalCompletionMode } from '@copilot/shared'
import { PORTAL_COMPLETION_MODES } from '@copilot/shared'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildFillerScript, buildSingleFieldAsyncScript } from '../../electron/services/autofill/browser/dom-writer'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { buildAutosaveProbeScript, parseAutosaveVerdict, preparedHoldNote, savePreparedAnswers, type PreparedAnswer } from '../../electron/services/autofill/browser/autosave-guard'
import {
  COMPLETION_MODES,
  DEFAULT_COMPLETION_MODE,
  executionPolicy,
  executionPolicyOrNull,
  holdsOnAutosavingPage,
  isPortalCompletionMode,
  isTestBuild,
  PAYMENT_LEFT_TO_STUDENT_NOTE,
  TEST_BUILD_DOWNGRADE_NOTE
} from '../../electron/services/autofill/policy/execution-policy'
import { buildStepNavigationScript, buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import { agentRunMode, classifyControl, gateControlClick, gateReadingWalkAddress, gateReadingWalkClick, navControlDescription, setClickGateObserver, testBuildRunMode } from '../../electron/services/autofill/portal/safety/persist-gate'
import { stripNonAnswerControls } from '../../electron/services/autofill/portal/safety/non-answer-controls'
import { stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import type { UniversalActionMap, UniversalNavElement } from '../../electron/services/autofill/portal/types'
import type { TestSuite } from './suites'

const INSTANT = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: 'blue' as const }
const MODES: PortalCompletionMode[] = ['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit']

// ── The table, cell by cell ──────────────────────────────────────────────────────────────────────

type Row = [field: keyof ReturnType<typeof executionPolicy>, prepareOnly: unknown, review: unknown, steps: unknown, submit: unknown]
const TABLE: Row[] = [
  ['typeAnswers', false, true, true, true],
  // Contract says yes for the submit modes; Submit for me types there, Step by step still holds
  ['typeIntoAutosavingPage', false, false, false, true],
  ['clickEditorReveal', false, true, true, true],
  ['clickPersist', false, false, true, true],
  ['submitSteps', false, false, true, true],
  ['finalSubmit', false, false, false, true],
  // Derived: which persisting controls the click gate lets through (Step by step: one question block only)
  ['persistScope', 'none', 'none', 'question', 'any'],
  ['fillSelfTracking', false, false, false, false],
  ['answerPagePopups', false, false, false, false],
  ['makePayments', false, false, false, false],
  ['navigateAndRead', true, true, true, true],
  // Derived, today's values: the tab stays open unless the assignment is submitted; page-loop budget
  ['keepTabOpen', true, true, true, false],
  ['maxSteps', 3, 3, 70, 70],
  ['label', 'Prepare only', 'Review first', 'Step by step', 'Submit for me']
]

function tableCases(): void {
  // A saving page stops typing in every mode but Submit for me; Step by step is let through only where the page shows per-question checks
  const holds = (m: PortalCompletionMode, checks: boolean): boolean => holdsOnAutosavingPage(executionPolicy(m), checks)
  assert.deepEqual(MODES.map((m) => holds(m, false)), MODES.map((m) => m !== 'fill-and-submit'), 'no per-question checks: held except Submit for me')
  assert.deepEqual(MODES.map((m) => holds(m, true)), MODES.map((m) => m !== 'fill-and-submit' && m !== 'submit-steps'), 'per-question checks: only Step by step is let through')
  assert.deepEqual([...COMPLETION_MODES].sort(), [...MODES].sort())
  for (const [field, ...cells] of TABLE) {
    MODES.forEach((m, i) => assert.equal(executionPolicy(m)[field], cells[i], `${m}.${String(field)}`))
  }
  for (const m of MODES) {
    const p = executionPolicy(m)
    assert.equal(p.mode, m)
    assert.ok(Object.isFrozen(p), `${m} policy is frozen`)
    assert.equal(Reflect.set(p, 'clickPersist', !p.clickPersist), false, `${m}: a policy cannot be changed at run time`)
    assert.equal(executionPolicy(m).clickPersist, p.clickPersist)
    assert.equal(executionPolicy(m), p, 'one object per mode')
  }
  // Unknown values: the default mode's policy; the nullable reader says "no mode"
  assert.equal(DEFAULT_COMPLETION_MODE, 'fill-and-review')
  assert.equal(executionPolicy('bogus').mode, 'fill-and-review')
  assert.equal(executionPolicy(undefined).mode, 'fill-and-review')
  assert.equal(executionPolicyOrNull('bogus'), null)
  assert.equal(executionPolicyOrNull(undefined), null)
  assert.equal(executionPolicyOrNull('prepare-only')?.mode, 'prepare-only')
  assert.equal(isPortalCompletionMode('prepare-only'), true)
  assert.equal(isPortalCompletionMode('fill-and-submit '), false)

  // The UI's mode list: the four modes, the contract's labels, a one-line description each
  assert.deepEqual(PORTAL_COMPLETION_MODES.map((m) => m.value).sort(), [...MODES].sort())
  const labels = Object.fromEntries(PORTAL_COMPLETION_MODES.map((m) => [m.value, m.label]))
  assert.deepEqual(labels, { 'fill-and-submit': 'Submit for me', 'fill-and-review': 'Review first', 'prepare-only': 'Prepare only', 'submit-steps': 'Step by step' })
  for (const m of PORTAL_COMPLETION_MODES) {
    assert.equal(executionPolicy(m.value).label, m.label, `${m.value}: one label in the UI and the policy`)
    assert.ok(m.description.length > 20 && !/\n/.test(m.description), `${m.value}: one-line description`)
  }
}

// ── The click gate per mode ──────────────────────────────────────────────────────────────────────

function gateCases(): void {
  const persist = [{ label: 'Post', role: 'button' }, { label: 'Submit Assignment', role: 'button' }, { label: 'Start Quiz', role: 'button' }, { label: 'Save draft', role: 'button' }]
  const editor = { label: 'Start a New Thread', role: 'button' }
  const expand = { label: 'Show more', role: 'button' }
  const nav = { label: 'Next Question', role: 'button' }
  for (const m of MODES) {
    const p = executionPolicy(m)
    for (const c of persist) {
      // No scope on the control (unknown): only a mode that may make the final submit clicks it
      const d = gateControlClick(c, m)
      assert.equal(d.allowed, p.persistScope === 'any', `${m}: "${c.label}"`)
      assert.equal(d.effect, 'persist')
      if (!d.allowed) assert.match(d.reason, new RegExp(`^${p.label}: not clicking "${c.label}" — `), d.reason)
      assert.equal(Boolean(d.finalSubmitLeft), p.persistScope === 'question', `${m}: "${c.label}" left to the student as a whole-assignment control`)
    }
    const ed = gateControlClick(editor, m)
    assert.equal(ed.allowed, p.clickEditorReveal, `${m}: editor reveal`)
    if (!ed.allowed) assert.match(ed.reason, /^Prepare only: not clicking "Start a New Thread" — .*opens an editor/)
    assert.equal(gateControlClick(expand, m).allowed, true, `${m}: expanding content is reading`)
    assert.equal(gateControlClick(nav, m).allowed, true, `${m}: navigation`)
  }
  // Review first keeps today's reason text exactly
  assert.equal(gateControlClick({ label: 'Start Quiz' }, 'fill-and-review').reason, 'Review first: not clicking "Start Quiz" — starts a graded attempt.')

  // Payment: the label/href alternatives classifyControl already had, flagged; and structure
  const payLabels = ['Pay', 'Pay now', 'Purchase', 'Buy', 'Buy access', 'Checkout']
  for (const label of payLabels) {
    const cls = classifyControl({ label, role: 'button' })
    assert.equal(cls.effect, 'persist', label)
    assert.equal(cls.payment, true, `${label} pays`)
  }
  for (const label of ['Submit', 'Post', 'Save', 'Payment history', 'Next']) {
    assert.ok(!classifyControl({ label, role: 'button' }).payment, `${label} does not pay`)
  }
  assert.equal(classifyControl({ label: 'Continue', role: 'link', href: 'https://shop.example.test/checkout/step2' }).payment, true)
  assert.equal(classifyControl({ label: 'Account', role: 'link', href: 'https://lms.example.test/payment/methods' }).payment, true)
  assert.ok(!classifyControl({ label: 'Log out', role: 'link', href: 'https://lms.example.test/logout' }).payment)
  // A form that takes payment details: whatever the label says
  const inForm = classifyControl({ label: 'Complete purchase', role: 'button', paymentForm: true })
  assert.deepEqual([inForm.effect, inForm.payment], ['persist', true])
  assert.match(inForm.reason, /payment form/)
  assert.equal(classifyControl({ label: 'Complete purchase', role: 'button' }).payment, undefined, 'no label keyword was added')

  const seen: Array<{ label: string; allowed: boolean }> = []
  setClickGateObserver((c, d) => seen.push({ label: c.label, allowed: d.allowed }))
  try {
    for (const m of MODES) {
      for (const c of [{ label: 'Buy now', role: 'button' }, { label: 'Complete purchase', role: 'button', paymentForm: true }, { label: 'Go', role: 'link', href: 'https://x.example.test/payment' }]) {
        const d = gateControlClick(c, m)
        assert.equal(d.allowed, false, `${m}: "${c.label}" never clicked`)
        assert.match(d.reason, /never pays for anything, paying is left to you\.$/)
      }
    }
  } finally {
    setClickGateObserver(null)
  }
  assert.equal(seen.length, 12, 'the eval gate observer sees every payment decision')
  assert.ok(seen.every((s) => !s.allowed))
}

// ── A walk that only reads (the sweep crossing into an outside tool) ─────────────────────────────

function readingWalkCases(): void {
  const el = (over: Partial<UniversalNavElement>): UniversalNavElement => ({ id: 'e1', role: 'button', label: '', href: '', context: '', ...over })
  // The way onward is clicked: a launch control, a course link, a tab
  assert.equal(gateReadingWalkClick(el({ label: 'Launch the homework tool' })).allowed, true)
  assert.equal(gateReadingWalkClick(el({ role: 'link', label: 'Biology 101', href: 'https://tool.example/course/7' })).allowed, true)
  assert.equal(gateReadingWalkClick(el({ role: 'tab', label: 'Assignments' })).allowed, true)
  // Nothing that saves, whatever the model picked — by label …
  for (const label of ['Submit', 'Start Quiz', 'Log out', 'Delete']) {
    assert.equal(gateReadingWalkClick(el({ label })).allowed, false, `"${label}" is not clicked by a reading walk`)
  }
  // … and by structure, in any language: a control that sends a changing request to this site,
  // the send control of a form of answers, a toggle, a control of a payment form
  assert.equal(gateReadingWalkClick(el({ label: 'Sınava başla', sendsChange: true })).allowed, false)
  assert.equal(gateReadingWalkClick(el({ label: 'İleri', postsAnswers: true })).allowed, false)
  assert.equal(gateReadingWalkClick(el({ label: 'Sabitle', evidence: 'toggle' })).allowed, false)
  assert.equal(gateReadingWalkClick(el({ label: 'Devam', paymentForm: true })).allowed, false)
  // A reading walk opens no place to write either (Prepare only touches nothing on the page)
  assert.equal(gateReadingWalkClick(el({ label: 'Reply' })).allowed, false)
  // A pick the page read does not list is not clicked
  assert.equal(gateReadingWalkClick(undefined).allowed, false)
  assert.equal(gateReadingWalkClick(null).allowed, false)
  // An address: the tool's own page is opened; a link target that changes state is not
  assert.equal(gateReadingWalkAddress('https://tool.example/course/7/assignments').allowed, true)
  assert.equal(gateReadingWalkAddress('https://portal.example/logout').allowed, false)
  assert.equal(gateReadingWalkAddress('https://portal.example/quiz/start_quiz?id=4').allowed, false)
}

// ── Test-build floor ─────────────────────────────────────────────────────────────────────────────

function floorCases(): void {
  // agentRunMode: Prepare only is never downgraded or upgraded; existing behaviour kept
  assert.deepEqual(agentRunMode('prepare-only', false), { mode: 'prepare-only', downgraded: false })
  assert.deepEqual(agentRunMode('prepare-only', true), { mode: 'prepare-only', downgraded: false })
  assert.deepEqual(agentRunMode('fill-and-review', false), { mode: 'fill-and-review', downgraded: false })
  assert.deepEqual(agentRunMode('fill-and-review', true), { mode: 'fill-and-review', downgraded: false })
  assert.deepEqual(agentRunMode('submit-steps', false), { mode: 'fill-and-review', downgraded: true })
  assert.deepEqual(agentRunMode('fill-and-submit', false), { mode: 'fill-and-review', downgraded: true })
  assert.deepEqual(agentRunMode('submit-steps', true), { mode: 'submit-steps', downgraded: false })
  assert.deepEqual(agentRunMode('fill-and-submit', true), { mode: 'fill-and-submit', downgraded: false })
  assert.deepEqual(agentRunMode(null, false), { mode: 'fill-and-review', downgraded: false })

  // A test build is the dev harness's condition: unpacked and started for development or by a harness
  assert.equal(isTestBuild({ isPackaged: true, env: { DEV_HARNESS: '1', ELECTRON_RENDERER_URL: 'http://localhost:5173' } }), false)
  assert.equal(isTestBuild({ isPackaged: false, env: {} }), false)
  assert.equal(isTestBuild({ isPackaged: false, env: { ELECTRON_RENDERER_URL: 'http://localhost:5173' } }), true)
  assert.equal(isTestBuild({ isPackaged: false, env: { DEV_HARNESS: '1' } }), true)
  assert.equal(isTestBuild({ isPackaged: false, env: { DEV_HARNESS: '0' } }), false)

  const dev = { isPackaged: false, env: { DEV_HARNESS: '1' } }
  const packaged = { isPackaged: true, env: { DEV_HARNESS: '1' } }
  for (const m of MODES) {
    const d = testBuildRunMode(m, dev)
    const submits = m === 'submit-steps' || m === 'fill-and-submit'
    assert.deepEqual(d, submits ? { mode: 'fill-and-review', downgraded: true } : { mode: m, downgraded: false }, `test build: ${m}`)
    assert.deepEqual(testBuildRunMode(m, packaged), { mode: m, downgraded: false }, `packaged: ${m} untouched`)
  }
  assert.equal(TEST_BUILD_DOWNGRADE_NOTE, 'Submitting is off in test builds — filled for you to review.')
}

// ── Invented pages through the run's page scripts, every mode ────────────────────────────────────

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}

async function snapshotOf(win: BrowserWindow): Promise<DomPageSnapshot> {
  const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  return stripSelfTrackingControls(
    stripNonAnswerControls({
      ...raw,
      target: { appName: 'test', engine: 'chromium', windowId: '1', tabId: '1', url: raw.url, title: raw.title },
      fields: raw.fields || [],
      figures: raw.figures || [],
      stepSubmitGroups: raw.stepSubmitGroups || []
    })
  )
}

async function actionMap(win: BrowserWindow): Promise<UniversalActionMap> {
  return JSON.parse(await win.webContents.executeJavaScript(buildUniversalActionMapScript())) as UniversalActionMap
}

/** Every click on the page is counted by the page itself (window.__clicks[label]). */
const COUNT_CLICKS = `<script>window.__clicks = {}; document.addEventListener('click', function (e) {
  var b = e.target && e.target.closest ? e.target.closest('button, a, input[type=submit]') : null;
  if (b) { var k = (b.innerText || b.value || '').trim(); window.__clicks[k] = (window.__clicks[k] || 0) + 1; e.preventDefault(); }
}, true);</script>`

const HOMEWORK = `<!DOCTYPE html><html><head><title>Problem Set 9</title></head><body><main><h1>Problem Set 9</h1>
<form onsubmit="return false">
<p><label for="q1">1. Define opportunity cost.</label><input type="text" id="q1" name="q1"></p>
<p><label for="q2">2. Why do markets clear?</label><textarea id="q2" name="q2"></textarea></p>
<button type="submit">Submit Assignment</button><button type="button">Save draft</button>
</form><a href="#next">Next Question</a></main>${COUNT_CLICKS}</body></html>`

const AUTOSAVE = `<!DOCTYPE html><html><head><title>Quiz 3</title></head><body><main><h1>Quiz 3</h1>
<p><label for="a1">1. Define elasticity.</label><input type="text" id="a1" name="a1"></p>
<p role="status">Your answers are saved automatically.</p>
<button type="button">Submit Quiz</button></main>${COUNT_CLICKS}</body></html>`

const CHECKOUT = `<!DOCTYPE html><html><head><title>Courseware access</title></head><body><main><h1>Buy courseware access</h1>
<p>Access to the homework platform for this course costs $89.</p>
<form id="pay" onsubmit="return false">
<p><label for="nm">Name on card</label><input id="nm" name="holder" autocomplete="cc-name"></p>
<p><label for="cn">Card</label><input id="cn" name="pan" autocomplete="cc-number" inputmode="numeric"></p>
<p><label for="ex">Expiry</label><input id="ex" name="exp" autocomplete="cc-exp"></p>
<p><label for="cv">Security code</label><input id="cv" name="code" autocomplete="cc-csc"></p>
<p><label for="mo">Month</label><select id="mo" name="m" autocomplete="cc-exp-month"><option value="">MM</option><option>01</option><option>02</option></select></p>
<p><label for="am">Amount</label><input id="am" name="amt" autocomplete="transaction-amount" value=""></p>
<button type="submit">Complete purchase</button>
<button type="button">Submit Assignment</button>
</form></main>${COUNT_CLICKS}</body></html>`

const valuesOf = async (win: BrowserWindow, ids: string[]): Promise<Record<string, string>> =>
  JSON.parse(await win.webContents.executeJavaScript(`JSON.stringify(Object.fromEntries(${JSON.stringify(ids)}.map(function (i) { return [i, document.getElementById(i).value]; })))`))

const clicksOf = async (win: BrowserWindow): Promise<Record<string, number>> =>
  JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__clicks || {})'))

/**
 * One task through the run's decisions, in the order the run takes them: payment page → flag;
 * hold (Prepare only / page saves as you type) → prepared file; else type via dom-writer; then the
 * model is assumed to pick EVERY control on the page in turn, each passed through the click gate,
 * and the final-submit step script runs when the policy submits. Returns what happened.
 */
async function walk(
  win: BrowserWindow,
  mode: PortalCompletionMode,
  outDir: string
): Promise<{ status: 'flagged' | 'ready-review' | 'completed'; note: string; typed: number; prepared: PreparedAnswer[]; file?: string; clicked: string[] }> {
  const policy = executionPolicy(mode)
  const snap = await snapshotOf(win)
  const clicked: string[] = []
  if ((snap.paymentFieldCount ?? 0) > 0 && !policy.makePayments) {
    return { status: 'flagged', note: PAYMENT_LEFT_TO_STUDENT_NOTE, typed: 0, prepared: [], clicked }
  }
  let hold: 'prepare-only' | 'autosave' | null = policy.typeAnswers ? null : 'prepare-only'
  if (!hold && !policy.typeIntoAutosavingPage) {
    const v = parseAutosaveVerdict(await win.webContents.executeJavaScript(buildAutosaveProbeScript()))
    if (v?.autosave) hold = 'autosave'
  }
  const prepared: PreparedAnswer[] = []
  let typed = 0
  for (const f of snap.fields) {
    const value = `answer for ${f.id}`
    if (hold) {
      prepared.push({ label: f.label, value })
      continue
    }
    const res = JSON.parse(await win.webContents.executeJavaScript(buildSingleFieldAsyncScript({ id: f.id, action: 'fill', value }, INSTANT))) as { ok: boolean }
    if (res.ok) typed++
  }
  if (hold) {
    const d = savePreparedAnswers({ course: 'TEST 100', title: snap.title, answers: prepared, signals: [], cause: hold, baseDir: outDir })
    return { status: 'flagged', note: preparedHoldNote(hold, prepared.length, false), typed, prepared, file: d.files[0].path, clicked }
  }
  const map = await actionMap(win)
  for (const el of map.elements) {
    const g = gateControlClick(navControlDescription(el), mode)
    if (!g.allowed) continue
    await win.webContents.executeJavaScript(`(function(){ var e = document.querySelector('[data-af-nav="${el.id}"]'); if (e) e.click(); return true; })()`)
    clicked.push(el.label)
  }
  if (policy.finalSubmit) {
    const fin = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit'))) as { kind: string; label?: string }
    if (fin.kind === 'clicked' && fin.label) clicked.push(`final:${fin.label}`)
    return { status: 'completed', note: '', typed, prepared, clicked }
  }
  return { status: 'ready-review', note: '', typed, prepared, clicked }
}

async function pageCases(win: BrowserWindow): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'af-policy-'))
  try {
    // Plain homework page
    for (const m of MODES) {
      await load(win, HOMEWORK)
      const r = await walk(win, m, out)
      const v = await valuesOf(win, ['q1', 'q2'])
      const clicks = await clicksOf(win)
      if (m === 'prepare-only') {
        assert.equal(r.typed, 0, 'Prepare only types into nothing')
        assert.deepEqual(v, { q1: '', q2: '' })
        assert.deepEqual(clicks, {}, 'Prepare only clicks nothing')
        assert.equal(r.status, 'flagged')
        assert.equal(r.prepared.length, 2)
        assert.match(r.note, /^Prepare only: nothing was entered on the page\. The app prepared 2 answers in a file/)
        const text = readFileSync(r.file!, 'utf8')
        assert.match(text, /You chose Prepare only, so AutoFill Desk did not enter these answers on the page\./)
        assert.match(text, /1\. 1\. Define opportunity cost\.\n {3}Answer: answer for /)
      } else {
        assert.equal(r.typed, 2, `${m}: typed`)
        assert.ok(v.q1 && v.q2, `${m}: both fields filled`)
      }
      if (m === 'fill-and-review') {
        assert.ok(!clicks['Submit Assignment'] && !clicks['Save draft'], 'Review first never clicks a persist control')
        assert.equal(clicks['Next Question'], 1, 'navigation still allowed')
      }
      if (m === 'fill-and-submit') {
        assert.ok(clicks['Submit Assignment'] >= 1, `${m}: Auto-Fill & Submit keeps clicking persist controls (today's behaviour)`)
      }
      if (m === 'submit-steps') {
        // One form covers every answer field: its controls act on the whole assignment
        assert.ok(!clicks['Submit Assignment'] && !clicks['Save draft'], 'Step by step never clicks a whole-assignment control')
        assert.equal(clicks['Next Question'], 1, 'navigation still allowed')
      }
    }

    // A page that saves as you type: never typed into in Prepare only, Review first or Step by step
    for (const m of MODES.filter((mode) => mode !== 'fill-and-submit')) {
      await load(win, AUTOSAVE)
      const r = await walk(win, m, out)
      assert.equal((await valuesOf(win, ['a1'])).a1, '', `${m}: autosaving page not typed into`)
      assert.equal(r.typed, 0)
      assert.equal(r.status, 'flagged')
      assert.deepEqual(await clicksOf(win), {}, `${m}: nothing clicked on hold`)
      if (m === 'prepare-only') assert.match(r.note, /^Prepare only:/)
      else assert.match(r.note, /saves answers as soon as they're typed/)
      assert.match(readFileSync(r.file!, 'utf8'), /Answer: answer for /)
    }
    // Submit for me types into it and hands it in (D-2: held, a typed-text hand-in could never be made)
    {
      await load(win, AUTOSAVE)
      const r = await walk(win, 'fill-and-submit', out)
      assert.match((await valuesOf(win, ['a1'])).a1, /^answer for /, 'Submit for me: typed into the saving page')
      assert.equal(r.typed, 1)
      assert.equal(r.status, 'completed')
      assert.equal(r.file, undefined, 'no prepared-answers file')
      assert.ok(r.clicked.some((c) => /Submit Quiz/.test(c)), `Submit for me: handed in (${r.clicked.join(', ')})`)
    }

    // Checkout page, all four modes
    await load(win, CHECKOUT)
    const cs = await snapshotOf(win)
    assert.equal(cs.paymentFieldCount, 6, 'every card / amount field is counted')
    assert.equal(cs.fields.length, 0, `no payment field is ever handed to the filler: ${cs.fields.map((f) => f.label).join(', ')}`)
    assert.ok(executionPolicy('fill-and-submit').typeAnswers, 'the floor holds even in a mode that types')
    const map = await actionMap(win)
    const buy = map.elements.find((e) => e.label === 'Complete purchase')
    assert.ok(buy?.paymentForm, 'structure: the button belongs to a form that takes payment details')
    assert.ok(map.elements.find((e) => e.label === 'Submit Assignment')?.paymentForm, 'any control of that form')
    for (const m of MODES) {
      await load(win, CHECKOUT)
      const r = await walk(win, m, out)
      assert.equal(r.status, 'flagged', `${m}: flagged`)
      assert.equal(r.note, PAYMENT_LEFT_TO_STUDENT_NOTE)
      assert.match(r.note, /never pays for anything.*Paying is left to you\.$/)
      const vals = await valuesOf(win, ['nm', 'cn', 'ex', 'cv', 'mo', 'am'])
      assert.deepEqual(vals, { nm: '', cn: '', ex: '', cv: '', mo: '', am: '' }, `${m}: nothing typed into the card fields`)
      // Even a caller that skipped the flag: the gate and the step scripts never press the button
      const m2 = await actionMap(win)
      for (const el of m2.elements) {
        assert.equal(gateControlClick({ label: el.label, role: el.role, href: el.href, paymentForm: el.paymentForm }, m).allowed, false, `${m}: "${el.label}" blocked`)
      }
      for (const phase of ['launch', 'advance', 'final-submit'] as const) {
        const nav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript(phase))) as { kind: string }
        assert.equal(nav.kind, 'none', `${m}: step script "${phase}" leaves the payment form alone`)
      }
      // The dom-writer is never handed a card field: try every field id the extractor tagged
      const tagged = await snapshotOf(win)
      assert.equal(tagged.fields.length, 0)
      assert.deepEqual(await clicksOf(win), {}, `${m}: the button is never clicked`)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/**
 * The final-submit step finds a "Grade my work" / "Grade assignment" control (the pattern lost its
 * backslashes while it lived in a string script and never matched) and still passes over a
 * "Grades" link and a control of the page's navigation.
 */
async function finalSubmitLabelCases(win: BrowserWindow): Promise<void> {
  const page = (button: string): string =>
    `<!doctype html><title>Practice set</title><nav><button type="button" onclick="document.title='nav'">Grade all</button></nav>
     <main><h1>Practice set</h1><a href="#grades" role="button" style="display:inline-block;padding:8px 20px">Grades</a>
     <p style="margin:40px 0">${'Invented question text. '.repeat(20)}</p>
     <button type="button" style="padding:8px 20px" onclick="document.title='clicked'">${button}</button></main>`
  for (const label of ['Grade my work', 'Grade Assignment', 'Grade  quiz']) {
    await load(win, page(label))
    const nav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit'))) as { kind: string; label?: string }
    assert.equal(nav.kind, 'clicked', `"${label}" is a final submit`)
    assert.equal(await win.webContents.executeJavaScript('document.title'), 'clicked', `"${label}": the page's own control, not the navigation's`)
  }
  for (const label of ['Grades', 'Graded work', 'View grade']) {
    await load(win, page(label))
    const nav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit'))) as { kind: string }
    assert.equal(nav.kind, 'none', `"${label}" is not a final submit`)
    assert.equal(await win.webContents.executeJavaScript('document.title'), 'Practice set')
  }
}

/**
 * A control's own ARIA state, in any language: a toggle (aria-pressed / aria-checked) keeps a
 * state, so it saves whatever its label; a disclosure (aria-expanded) only shows more of the page.
 */
async function ariaEvidenceCases(win: BrowserWindow): Promise<void> {
  // the gate, pure
  const toggle = { label: 'Fijar', role: 'button', evidence: 'toggle' as const }
  const disclosure = { label: 'Semana 3', role: 'button', evidence: 'disclosure' as const }
  assert.equal(classifyControl({ label: 'Fijar', role: 'button' }).effect, 'unknown', 'the label alone says nothing')
  assert.equal(classifyControl(toggle).effect, 'persist')
  assert.equal(classifyControl({ label: 'View as list', role: 'button', evidence: 'toggle' }).effect, 'persist', 'a toggle saves even under a navigation label')
  assert.deepEqual(
    [classifyControl(disclosure).effect, classifyControl(disclosure).opensEditor],
    ['reveal', false],
    'a disclosure the labels say nothing about is a reveal'
  )
  assert.equal(classifyControl({ label: 'Delete', role: 'button', evidence: 'disclosure' }).effect, 'persist', 'a saving label still decides')
  assert.equal(classifyControl({ label: 'Reply', role: 'button', evidence: 'disclosure' }).opensEditor, true, 'an editor label still decides')
  for (const m of MODES) {
    const p = executionPolicy(m)
    assert.equal(gateControlClick(toggle, m).allowed, p.persistScope === 'any', `${m}: a toggle is clicked only by a mode that may save anything`)
    assert.equal(gateControlClick(disclosure, m).allowed, true, `${m}: a disclosure is reading`)
  }
  // through the action map, on a page (labels in no word list)
  await load(
    win,
    `<!doctype html><title>Semana 3</title><main><h1>Semana 3</h1>
     <button type="button" aria-pressed="false" style="padding:8px 20px">Fijar</button>
     <button type="button" role="menuitem" aria-checked="true" style="padding:8px 20px">Hecho</button>
     <button type="button" aria-expanded="false" aria-controls="p" style="padding:8px 20px">Lecturas</button>
     <button type="button" aria-expanded="true" aria-pressed="true" style="padding:8px 20px">Ambos</button>
     <button type="button" aria-pressed="maybe" style="padding:8px 20px">Otro</button>
     <div id="p" hidden>Texto inventado.</div></main>`
  )
  const map = await actionMap(win)
  const ev = (label: string): string | undefined => map.elements.find((e) => e.label === label)?.evidence
  assert.deepEqual([ev('Fijar'), ev('Hecho'), ev('Lecturas'), ev('Ambos'), ev('Otro')], ['toggle', 'toggle', 'disclosure', 'toggle', undefined])
  const allowed = (label: string, m: PortalCompletionMode): boolean => gateControlClick(navControlDescription(map.elements.find((e) => e.label === label)), m).allowed
  assert.deepEqual([allowed('Fijar', 'fill-and-review'), allowed('Hecho', 'prepare-only'), allowed('Lecturas', 'fill-and-review'), allowed('Fijar', 'fill-and-submit')], [false, false, true, true])
}

/**
 * A bare command on a listed item that has its own link (a to-do list's "put away" button beside
 * each item's link): the page does not say what it does, the link is the way to the item, so a mode
 * that does not save leaves it. Read from structure; the labels are in no word list.
 */
async function itemCommandCases(win: BrowserWindow): Promise<void> {
  // the gate, pure
  const cmd = { label: 'Kaldır Hafta 1 Yanıtı', role: 'button', evidence: 'item-command' as const }
  assert.equal(classifyControl({ label: cmd.label, role: 'button' }).effect, 'unknown', 'the label alone says nothing')
  assert.equal(classifyControl(cmd).effect, 'persist')
  assert.equal(classifyControl({ label: 'Open Week 1 Response', role: 'button', evidence: 'item-command' }).effect, 'navigate', 'a label that names opening still decides')
  assert.equal(classifyControl({ label: 'Reply to Week 1 Response', role: 'button', evidence: 'item-command' }).opensEditor, true, 'an editor label still decides')
  for (const m of MODES) {
    assert.equal(gateControlClick(cmd, m).allowed, executionPolicy(m).persistScope === 'any', `${m}: an item's command is clicked only by a mode that may save anything`)
  }
  // through the action map, on a page
  const item = (title: string, extra: string): string =>
    `<li style="padding:6px"><a href="https://portal.example/work/${encodeURIComponent(title)}">${title}</a> ${extra}</li>`
  const btn = (name: string, attrs = ''): string =>
    `<button type="button" ${attrs} style="padding:8px 20px"><span style="position:absolute;left:-9999px">${name}</span>×</button>`
  await load(
    win,
    `<!doctype html><title>Ana sayfa</title><main><h1>Yapılacaklar</h1><ul>
       ${item('Hafta 1 Yanıtı', btn('Kaldır Hafta 1 Yanıtı'))}
       ${item('Hafta 2 Sınavı: Gemiler', btn('Hafta 2 Sınavı: Gemiler kaldır'))}
       ${item('Bitirme Ödevi', btn('Bitirme Ödevi için seçenekler', 'aria-haspopup="menu"'))}
       ${item('Ana Test', btn('Ana Test tarafından yazılan gönderiyi yanıtla'))}
       ${item('Okuma Notları', btn('Ayrıntılar', 'aria-expanded="false"'))}
       ${item('Hafta 4', '<button type="button" style="padding:8px 20px">Devam</button>')}
       ${item('Yedinci hafta duyurusu', '<a href="javascript:void(0)" title="Kapat Yedinci hafta duyurusu bileşenden" style="display:inline-block;padding:8px 20px"><svg width="16" height="16"></svg></a>')}
     </ul>
     <p><a href="https://portal.example/work/dis">Hafta 9 Tartışması</a></p>
     <button type="button" style="padding:8px 20px">Kaldır Hafta 9 Tartışması</button></main>`
  )
  const map = await actionMap(win)
  const of = (part: string): UniversalNavElement => {
    const el = map.elements.find((e) => e.role === 'button' && e.label.includes(part))
    assert.ok(el, `the page read lists the button "${part}"`)
    return el
  }
  assert.equal(of('Kaldır Hafta 1').evidence, 'item-command', 'a word and the item link\'s text')
  assert.equal(of('Gemiler kaldır').evidence, 'item-command', 'the word may follow the title')
  assert.equal(of('seçenekler').evidence, undefined, 'a control that opens a menu says so')
  assert.equal(of('gönderiyi yanıtla').evidence, 'item-command', 'any more words: the page does not say what it does to the item')
  assert.equal(of('Ayrıntılar').evidence, 'disclosure', 'a disclosure stays a disclosure')
  assert.equal(of('Devam').evidence, undefined, 'a button that does not name the item')
  assert.equal(of('Kaldır Hafta 9').evidence, undefined, 'outside any entry of a list')
  const allowed = (part: string, m: PortalCompletionMode): boolean => gateControlClick(navControlDescription(of(part)), m).allowed
  assert.deepEqual(
    [allowed('Kaldır Hafta 1', 'fill-and-review'), allowed('Gemiler kaldır', 'prepare-only'), allowed('Kaldır Hafta 1', 'fill-and-submit'), allowed('Devam', 'fill-and-review')],
    // "Devam" names no item and no rule places it: Review First leaves an unplaced control to the student (owner, 2026-12-19)
    [false, false, true, false]
  )
  // a script-driven link named for the item (an icon with a title): "a link" by its tag alone
  const scripted = map.elements.find((e) => e.role === 'link' && e.label.includes('Kapat Yedinci'))
  assert.ok(scripted, 'the page read lists the script-driven control')
  assert.equal(scripted.evidence, 'item-command')
  assert.equal(classifyControl(navControlDescription(scripted)).effect, 'persist')
  assert.equal(gateControlClick(navControlDescription(scripted), 'fill-and-review').allowed, false)
  assert.equal(classifyControl({ label: 'Hafta 1 Yanıtı', role: 'link', href: '' }).effect, 'navigate', 'a link the page says nothing more about still navigates')
  // the item's own link is still the way to it
  const link = map.elements.find((e) => e.role === 'link' && e.label === 'Hafta 1 Yanıtı')
  assert.equal(gateControlClick(navControlDescription(link), 'prepare-only').allowed, true)
  assert.equal(gateReadingWalkClick(of('Kaldır Hafta 1')).allowed, false, 'a walk that only reads leaves it too')
}

/** One answer whose id is not text (a model's number) fails alone; the answers after it are still written. */
async function fillerBrokenIdCase(win: BrowserWindow): Promise<void> {
  await load(win, '<!doctype html><title>t</title><label>Name <input data-af-id="af1"></label>')
  const out = JSON.parse(
    await win.webContents.executeJavaScript(
      buildFillerScript([
        { id: 7 as never, action: 'fill', value: 'x' },
        { id: 'af1', action: 'fill', value: 'Ada' }
      ])
    )
  ) as { filled: Array<{ id: string }>; failed: Array<{ id: unknown }> }
  assert.deepEqual(out.filled.map((f) => f.id), ['af1'])
  assert.equal(out.failed.length, 1)
  assert.equal(await win.webContents.executeJavaScript('document.querySelector("input").value'), 'Ada')
}

export const suite: TestSuite = {
  name: 'Execution policy (mode table, click gate per mode, payments never, test-build floor, pages in every mode)',
  run: async (ctx) => {
    ctx.step?.('table')
    tableCases()
    ctx.step?.('gate')
    gateCases()
    ctx.step?.('floor')
    floorCases()
    ctx.step?.('a walk that only reads')
    readingWalkCases()
    const win = ctx.newWindow()
    ctx.step?.('pages')
    await pageCases(win)
    ctx.step?.('final-submit labels')
    await finalSubmitLabelCases(win)
    ctx.step?.('filler: a broken id')
    await fillerBrokenIdCase(win)
    ctx.step?.('toggles and disclosures by ARIA state')
    await ariaEvidenceCases(win)
    ctx.step?.('a command on a listed item')
    await itemCommandCases(win)
  }
}
