/**
 * Step by step never makes the final submission (roadmap A6, gates half). The click gate
 * (portal/safety/persist-gate.ts `gateControlClick`) reads the policy's derived `persistScope`: in a mode
 * that checks single questions (`question`) a persisting control is clicked only when the page's
 * STRUCTURE shows it acts on one question block (`ControlDescription.scope`), never from its label.
 *
 *  - The scope decision: the extractor's question blocks (browser/dom-extractor.ts) are `question`
 *    only when at least two disjoint blocks each hold answer fields and carry their own submit
 *    control; one block, the form / body fallback, or blocks without fields are `page`; a control
 *    outside every block has no scope (unknown). The action map carries the same scope.
 *  - The gate per mode, the end-of-task note, and invented pages walked through the run's page
 *    scripts: per-question submits on a multi-question page are clicked, the page's own "Submit
 *    Assignment" / "Save draft" are not; a one-question page, a flat form, a page whose only other
 *    field-holding form is someone else's (a subscribe box) and a 3-step wizard's last step are
 *    left to the student.
 *  - The controller seam (item 5): every gate call site in controller.ts builds its description with
 *    `navControlDescription` / `stepGroupControlDescription`, which carry the page's payment and
 *    scope signals; a payment-form control from a real action map is blocked in every mode.
 *
 * Zero network/API use; submit modes run only against invented pages, and every click is swallowed
 * by the page itself.
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { PortalCompletionMode } from '@copilot/shared'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot, DomStepSubmitGroup } from '../../electron/services/autofill/browser/types'
import {
  executionPolicy,
  FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE,
  finalSubmitLeftNote,
  PAYMENT_LEFT_TO_STUDENT_NOTE
} from '../../electron/services/autofill/policy/execution-policy'
import { buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import {
  gateControlClick,
  navControlDescription,
  stepGroupControlDescription
} from '../../electron/services/autofill/portal/safety/persist-gate'
import type { UniversalActionMap, UniversalNavElement } from '../../electron/services/autofill/portal/types'
import type { TestSuite } from './suites'

const MODES: PortalCompletionMode[] = ['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit']

// ── The gate with a scope, per mode ──────────────────────────────────────────────────────────────

function gateCases(): void {
  for (const m of MODES) {
    const p = executionPolicy(m)
    const q = gateControlClick({ label: 'Submit Answer', role: 'button', scope: 'question' }, m)
    const pg = gateControlClick({ label: 'Submit Answer', role: 'button', scope: 'page' }, m)
    const unk = gateControlClick({ label: 'Submit Answer', role: 'button' }, m)
    assert.equal(q.effect, 'persist')
    assert.equal(q.allowed, p.persistScope !== 'none', `${m}: a per-question submit`)
    assert.equal(pg.allowed, p.persistScope === 'any', `${m}: a whole-page submit`)
    assert.equal(unk.allowed, p.persistScope === 'any', `${m}: a submit of unknown scope`)
    if (p.persistScope === 'question') {
      for (const d of [pg, unk]) {
        assert.equal(d.finalSubmitLeft, true)
        assert.match(d.reason, /^Step by step: not clicking "Submit Answer" — .*acts on the whole assignment, not one question; that is left to you\.$/)
      }
    }
    if (p.persistScope === 'none') assert.ok(!q.finalSubmitLeft && !pg.finalSubmitLeft, `${m}: blocked as before, not as a final submit`)
    // Scope only narrows persisting controls: reading and navigation are untouched
    assert.equal(gateControlClick({ label: 'Next Question', role: 'button', scope: 'page' }, m).allowed, true, `${m}: navigation`)
    assert.equal(gateControlClick({ label: 'Show more', role: 'button' }, m).allowed, true, `${m}: expand`)
    // A payment control is never clicked, whatever its scope
    const pay = gateControlClick({ label: 'Check answer', role: 'button', paymentForm: true, scope: 'question' }, m)
    assert.equal(pay.allowed, false, `${m}: payment with question scope`)
    assert.match(pay.reason, /never pays for anything, paying is left to you\.$/)
    // A start-attempt control has no question scope: only Auto-Fill & Submit starts it
    assert.equal(gateControlClick({ label: 'Start Quiz', role: 'button' }, m).allowed, p.persistScope === 'any', `${m}: start quiz`)
  }

  // The no-more-clicks invariant: for every control, every mode allows at most what it allowed
  // before this change (clickPersist alone decided persisting controls)
  const controls = [
    { label: 'Submit Answer', role: 'button', scope: 'question' as const },
    { label: 'Submit Answer', role: 'button', scope: 'page' as const },
    { label: 'Submit Assignment', role: 'button' },
    { label: 'Save draft', role: 'button' },
    { label: 'Start a New Thread', role: 'button' },
    { label: 'Next Question', role: 'button' },
    { label: 'Buy now', role: 'button', scope: 'question' as const }
  ]
  for (const m of MODES) {
    const p = executionPolicy(m)
    for (const c of controls) {
      const now = gateControlClick(c, m).allowed
      const { scope: _scope, ...withoutScope } = c as typeof c & { scope?: unknown }
      const cls = gateControlClick(withoutScope, 'fill-and-submit')
      const before = cls.effect === 'persist' ? p.clickPersist && cls.allowed : gateControlClick(withoutScope, m).allowed
      assert.ok(!now || before, `${m}: "${c.label}" is not clicked more than before`)
    }
  }

  // The question block's own submit control: a submit whatever its label says
  const g = (scope: DomStepSubmitGroup['scope'], label = 'Verify answer', paymentForm?: boolean) =>
    stepGroupControlDescription({ label, heading: 'Question 2', scope, paymentForm })
  assert.deepEqual(g('question'), { label: 'Verify answer', role: 'button', type: 'submit', context: 'Question 2', paymentForm: undefined, scope: 'question' })
  assert.equal(gateControlClick(g('question'), 'submit-steps').allowed, true)
  assert.equal(gateControlClick(g('page'), 'submit-steps').allowed, false)
  assert.equal(gateControlClick(g(undefined), 'submit-steps').allowed, false, 'an old snapshot without a scope is unknown')
  assert.equal(gateControlClick(g('page'), 'fill-and-submit').allowed, true, 'Auto-Fill & Submit: unchanged')
  assert.equal(gateControlClick(g('page'), 'fill-and-review').allowed, false)
  assert.equal(gateControlClick(g('question', 'Verify answer', true), 'fill-and-submit').allowed, false, 'payment form: never')

  // The end-of-task note
  assert.equal(finalSubmitLeftNote(3, 2), `Filled 3 answer(s) and checked 2 question(s). ${FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE}`)
  assert.equal(finalSubmitLeftNote(1, 0), `Filled 1 answer(s). ${FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE}`)
  assert.equal(finalSubmitLeftNote(0, 4), `Checked 4 saved question(s). ${FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE}`)
  assert.match(FINAL_SUBMIT_LEFT_TO_STUDENT_NOTE, /^Submitting the whole assignment is left to you — /)
}

// ── The controller seam: what the click sites hand the gate ──────────────────────────────────────

function seamCases(): void {
  const el: UniversalNavElement = { id: 'E3', role: 'button', label: 'Complete purchase', href: '', context: 'Card', paymentForm: true }
  assert.deepEqual(navControlDescription(el), { id: 'E3', label: 'Complete purchase', role: 'button', href: '', context: 'Card', paymentForm: true, scope: undefined })
  assert.deepEqual(navControlDescription({ ...el, paymentForm: undefined, scope: 'question', label: 'Check Answer' }).scope, 'question')
  assert.deepEqual(navControlDescription(undefined), { label: '', role: undefined, href: undefined, context: undefined, paymentForm: undefined, scope: undefined })
  for (const m of MODES) assert.equal(gateControlClick(navControlDescription(el), m).allowed, false, `${m}: the payment flag reaches the gate`)

  // Every gate call across the controller modules builds its description with the helpers (no hand-built literal that
  // could drop the payment or scope signal)
  const autofillDir = [join(process.cwd(), 'apps/desktop/electron/services/autofill'), join(process.cwd(), 'electron/services/autofill')].find((d) => existsSync(join(d, 'controller.ts')))
  assert.ok(autofillDir, 'autofill controller directory found from the repo root or the desktop workspace')
  const controllerDir = join(autofillDir as string, 'controller')
  const controllerFiles = [
    join(autofillDir as string, 'controller.ts'),
    ...(existsSync(controllerDir) ? readdirSync(controllerDir).filter((f) => f.endsWith('.ts')).map((f) => join(controllerDir, f)) : [])
  ]
  const text = controllerFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
  const calls = [...text.matchAll(/gateControlClick\(\s*([^,]+?),/g)].map((x) => x[1].trim())
  // Task-action clicks now go through gateTaskActionClick (persist-gate.ts), so fewer direct calls remain here
  assert.ok(calls.length >= 1, `gate call sites: ${calls.length}`)
  for (const arg of calls) {
    assert.ok(/^(navControlDescription|stepGroupControlDescription)\(/.test(arg) || arg === 'desc', `controller passes a helper-built description: ${arg}`)
  }
  assert.match(text, /const desc = navControlDescription\(el\)/)
}

// ── Invented pages through the run's page scripts ────────────────────────────────────────────────

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}

async function snapshotOf(win: BrowserWindow): Promise<DomPageSnapshot> {
  const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  return { ...raw, stepSubmitGroups: raw.stepSubmitGroups || [] }
}

async function actionMap(win: BrowserWindow): Promise<UniversalActionMap> {
  return JSON.parse(await win.webContents.executeJavaScript(buildUniversalActionMapScript())) as UniversalActionMap
}

/** Every click on the page is counted and swallowed by the page itself. */
const COUNT_CLICKS = `<script>window.__clicks = {}; document.addEventListener('click', function (e) {
  var b = e.target && e.target.closest ? e.target.closest('button, a, input[type=submit]') : null;
  if (b) { var k = (b.innerText || b.value || '').trim(); window.__clicks[k] = (window.__clicks[k] || 0) + 1; e.preventDefault(); }
}, true);</script>`

const clicksOf = async (win: BrowserWindow): Promise<Record<string, number>> =>
  JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__clicks || {})'))

/** The clicks on anything but the page's one navigation link (allowed in every mode). */
const persisting = (clicks: Record<string, number>): string[] => Object.keys(clicks).filter((k) => k !== 'Course Home')

const shell = (title: string, body: string): string =>
  `<!DOCTYPE html><html><head><title>${title}</title></head><body><header><nav><a href="#home">Course Home</a></nav></header><main><h1>${title}</h1>${body}</main>${COUNT_CLICKS}</body></html>`

const block = (n: number, button: string): string =>
  `<div><h3>Question ${n}</h3><p><label for="q${n}">${n}. What is ${n} + ${n}?</label><input type="text" id="q${n}" name="q${n}"></p><div><button type="button">${button}</button></div></div>`

/** Three question blocks, each with its own submit, and the page's own controls at the bottom. */
const MULTI = shell(
  'Homework 4',
  `<form onsubmit="return false">${block(1, 'Submit Answer')}${block(2, 'Submit Answer')}${block(3, 'Check Answer')}
  <div><button type="submit">Submit Assignment</button><button type="button">Save draft</button></div></form>`
)

/** A quiz whose questions each carry their own "Check" (a label no list names), then the page's own controls. */
const blockSubmit = (n: number): string =>
  `<div><h3>Question ${n}</h3><p><label for="q${n}">${n}. What is ${n} + ${n}?</label><input type="text" id="q${n}" name="q${n}"></p><div><input type="submit" value="Check"></div></div>`
const CHECK_QUIZ = shell(
  'Quiz 4',
  `<form method="POST" onsubmit="return false">${blockSubmit(1)}${blockSubmit(2)}${blockSubmit(3)}<div><input type="submit" value="Next page"></div></form>`
)

/** A search form and a separate reply form, each with one submit beside a field: not a quiz's checks. */
const SEARCH_AND_POST = shell(
  'Forum',
  `<form method="POST" onsubmit="return false"><label for="s">Search forums</label><input id="s" type="text"><input type="submit" value="Search forums"></form>
  <form method="POST" onsubmit="return false"><label for="r">Your reply</label><input id="r" type="text"><input type="submit" value="Post to forum"></form>`
)

/** One question with its check button: the block covers every answer field on the page. */
const SINGLE = shell('Question 5 of 20', `<form onsubmit="return false">${block(5, 'Check Answer')}</form>`)

/** One question block and the page's own submit: still one block, so the check covers the page. */
const SINGLE_PLUS_FINAL = shell(
  'Quiz 2',
  `<form onsubmit="return false">${block(1, 'Check Answer')}<p><button type="submit">Submit Assignment</button></p></form>`
)

/** Two check buttons in a flat form with no block around either: no block holds fields of its own. */
const FLAT = shell(
  'Worksheet',
  `<form onsubmit="return false"><label for="a">A</label><input id="a"><button type="button">Check Answer</button><label for="b">B</label><input id="b"><button type="button">Check Answer</button></form>`
)

/** A quiz form and somebody else's form beside it (a subscribe box): no question blocks at all. */
const QUIZ_AND_SUBSCRIBE = shell(
  'Quiz 3',
  `<form onsubmit="return false"><p><label for="x">1. Define GDP.</label><input id="x"></p><p><label for="y">2. Define CPI.</label><input id="y"></p><button type="submit">Submit Quiz</button></form>
  <aside><form onsubmit="return false"><label for="em">Newsletter</label><input id="em" type="email"><button type="submit">Subscribe</button></form></aside>`
)

/** The mock portal's 3-step wizard (scripts/mock-portal-server.ts renderWizard), one step per page. */
const wizard = (step: number, button: string): string =>
  shell(
    `Module 9 Multi-Step Check — Question ${step} of 3`,
    `<form method="POST" action="#step-${step}"><div><p><strong>Step ${step}: enter the value.</strong></p><input type="text" name="s${step}"></div><div><button type="submit">${button}</button></div></form>`
  )

interface Walked {
  groups: DomStepSubmitGroup[]
  map: UniversalActionMap
  clicked: string[]
  left: string[]
  clicks: Record<string, number>
}

/**
 * The model is assumed to pick EVERY control of the action map in turn (the run's after-solve
 * step); each passes the gate with the description the controller builds. Returns what happened.
 */
async function walk(win: BrowserWindow, html: string, mode: PortalCompletionMode): Promise<Walked> {
  await load(win, html)
  const snap = await snapshotOf(win)
  const map = await actionMap(win)
  const clicked: string[] = []
  const left: string[] = []
  for (const el of map.elements) {
    const d = gateControlClick(navControlDescription(el), mode)
    if (d.finalSubmitLeft) left.push(el.label)
    if (!d.allowed) continue
    await win.webContents.executeJavaScript(`(function(){ var e = document.querySelector('[data-af-nav="${el.id}"]'); if (e) e.click(); return true; })()`)
    clicked.push(el.label)
  }
  return { groups: snap.stepSubmitGroups || [], map, clicked, left, clicks: await clicksOf(win) }
}

async function pageCases(win: BrowserWindow): Promise<void> {
  // Multi-question page: three blocks, each holding one of the page's three answer fields
  {
    const r = await walk(win, MULTI, 'submit-steps')
    assert.deepEqual(r.groups.map((g) => [g.label, g.scope]), [['Submit Answer', 'question'], ['Submit Answer', 'question'], ['Check Answer', 'question']])
    assert.deepEqual(r.groups.map((g) => g.unansweredFieldIds.length), [1, 1, 1])
    const scoped = Object.fromEntries(r.map.elements.map((e) => [`${e.label}#${e.id}`, e.scope ?? null]))
    assert.equal(r.map.elements.filter((e) => e.scope === 'question').length, 3, JSON.stringify(scoped))
    assert.equal(r.map.elements.find((e) => e.label === 'Submit Assignment')?.scope, undefined, 'outside every block: unknown')
    assert.equal(r.clicks['Submit Answer'], 2, 'Step by step checks each question')
    assert.equal(r.clicks['Check Answer'], 1)
    assert.ok(!r.clicks['Submit Assignment'] && !r.clicks['Save draft'], `the final submit is never clicked: ${JSON.stringify(r.clicks)}`)
    assert.deepEqual(r.left.sort(), ['Save draft', 'Submit Assignment'])
    // The step-submit path (controller's question loop) decides the same from the groups
    for (const g of r.groups) assert.equal(gateControlClick(stepGroupControlDescription(g), 'submit-steps').allowed, true)

    const all = await walk(win, MULTI, 'fill-and-submit')
    assert.equal(all.clicks['Submit Assignment'], 1, 'Auto-Fill & Submit: unchanged')
    assert.equal(all.clicks['Submit Answer'], 2)
    for (const m of ['fill-and-review', 'prepare-only'] as const) {
      const none = await walk(win, MULTI, m)
      assert.deepEqual(persisting(none.clicks), [], `${m}: no persisting control`)
    }
  }

  // A per-question control under a label no list names: found by structure (two or more blocks that each hold answer fields and one submit)
  {
    const r = await walk(win, CHECK_QUIZ, 'submit-steps')
    assert.deepEqual(r.groups.map((g) => [g.label, g.scope]), [['Check', 'question'], ['Check', 'question'], ['Check', 'question']])
    assert.equal(r.clicks['Check'], 3, 'Step by step checks each question')
    assert.ok(!r.clicks['Next page'], `the page's own submit is left to the student: ${JSON.stringify(r.clicks)}`)
  }

  // Two forms that each hold one field and one submit are not a quiz's per-question checks: nothing is grouped or pressed
  {
    const r = await walk(win, SEARCH_AND_POST, 'submit-steps')
    assert.deepEqual(r.groups, [])
    assert.deepEqual(persisting(r.clicks), [], `no persisting click: ${JSON.stringify(r.clicks)}`)
  }

  // Pages whose submit control covers the whole page: nothing persisting clicked in Step by step
  for (const [name, html, wantGroups] of [
    ['one-question page', SINGLE, 1],
    ['one block + page submit', SINGLE_PLUS_FINAL, 1],
    ['flat form', FLAT, 2],
    ['quiz + subscribe box', QUIZ_AND_SUBSCRIBE, 0]
  ] as const) {
    const r = await walk(win, html, 'submit-steps')
    assert.equal(r.groups.length, wantGroups, `${name}: blocks found`)
    assert.ok(r.groups.every((g) => g.scope === 'page'), `${name}: every block covers the page`)
    assert.ok(r.map.elements.every((e) => e.scope !== 'question'), `${name}: no control is per-question`)
    for (const g of r.groups) {
      const d = gateControlClick(stepGroupControlDescription(g), 'submit-steps')
      assert.equal(d.allowed, false, `${name}: "${g.label}" left to the student`)
      assert.equal(d.finalSubmitLeft, true)
    }
    assert.deepEqual(persisting(r.clicks), [], `${name}: no persisting click: ${JSON.stringify(r.clicks)}`)
    assert.ok(r.left.length >= 1, `${name}: the run is told the final submit was left`)
    const all = await walk(win, html, 'fill-and-submit')
    assert.ok(persisting(all.clicks).length >= 1, `${name}: Auto-Fill & Submit unchanged`)
  }

  // The 3-step wizard: each step's control is the only submit of the only form, covering every answer
  // field — the last step cannot be told from the others by structure. Every step control is the
  // submit of a POST form that holds the step's answer, so it SENDS that answer whatever it is called
  // ("Next Question" included): only Auto-Fill & Submit clicks it; the other modes leave it to the student.
  {
    const s1 = await walk(win, wizard(1, 'Next Question'), 'submit-steps')
    assert.ok(s1.map.elements.find((e) => e.label === 'Next Question')?.postsAnswers, 'the step control posts the form of answers')
    assert.ok(!s1.clicks['Next Question'], 'wizard step 1: a "next" that sends the answer is not clicked in Step by step')
    for (const m of ['fill-and-review', 'prepare-only'] as const) {
      const r = await walk(win, wizard(1, 'Next Question'), m)
      assert.ok(!r.clicks['Next Question'], `${m}: a "next" that sends the answer is not clicked`)
    }
    const s1auto = await walk(win, wizard(1, 'Next Question'), 'fill-and-submit')
    assert.equal(s1auto.clicks['Next Question'], 1, 'Auto-Fill & Submit: advances as before')
    // A "next" that sends nothing (no form, or a GET form) is still navigation in every mode
    const plainNext = await walk(win, shell('Reading 2', `<p>Page 1 of 3.</p><form method="GET" action="#p2"><input type="text" name="q"><button type="submit">Next Page</button></form><button type="button">Continue</button>`), 'fill-and-review')
    assert.equal(plainNext.clicks['Next Page'], 1, 'a GET form sends no answers')
    assert.equal(plainNext.clicks['Continue'], 1, 'a control with no form is judged by the rules as before')
    const s3 = await walk(win, wizard(3, 'Finish &amp; Submit'), 'submit-steps')
    assert.ok(!s3.clicks['Finish & Submit'], 'wizard last step: never submitted')
    assert.deepEqual(s3.left, ['Finish & Submit'])
    const saveStep = await walk(win, wizard(1, 'Save and continue'), 'submit-steps')
    assert.deepEqual(saveStep.groups.map((g) => g.scope), ['page'], 'a persisting step control covers the page')
    assert.ok(!saveStep.clicks['Save and continue'], 'conservative: a persisting wizard step is left to the student')
    const auto = await walk(win, wizard(3, 'Finish &amp; Submit'), 'fill-and-submit')
    assert.equal(auto.clicks['Finish & Submit'], 1, 'Auto-Fill & Submit: unchanged')
  }

  // A re-extract clears the stamp: once the page has one block left, its control is page-level
  {
    await load(win, MULTI)
    await snapshotOf(win)
    await win.webContents.executeJavaScript(
      `(function(){ var bs = document.querySelectorAll('[data-af-qsubmit]'); bs[1].closest('div').parentElement.remove(); bs[2].closest('div').parentElement.remove(); return true; })()`
    )
    const again = await snapshotOf(win)
    assert.deepEqual(again.stepSubmitGroups?.map((g) => g.scope), ['page'])
    const map = await actionMap(win)
    assert.equal(map.elements.find((e) => e.label === 'Submit Answer')?.scope, 'page')
  }

  // A payment page: the payment structure reaches the gate from the action map in every mode
  {
    const CHECKOUT = shell(
      'Courseware access',
      `<form onsubmit="return false"><label for="cn">Card</label><input id="cn" autocomplete="cc-number"><button type="submit">Complete purchase</button></form>`
    )
    for (const m of MODES) {
      const r = await walk(win, CHECKOUT, m)
      assert.ok(r.map.elements.find((e) => e.label === 'Complete purchase')?.paymentForm)
      assert.ok(!r.clicks['Complete purchase'], `${m}: never pays`)
      assert.match(PAYMENT_LEFT_TO_STUDENT_NOTE, /Paying is left to you\.$/)
    }
  }
}

export const suite: TestSuite = {
  name: 'Step by step scope (per-question submits from structure, final submit left to the student, controller gate seam)',
  run: async (ctx) => {
    ctx.step?.('gate')
    gateCases()
    ctx.step?.('seam')
    seamCases()
    const win = ctx.newWindow()
    ctx.step?.('pages')
    await pageCases(win)
  }
}
