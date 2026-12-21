/**
 * The portal action gate: every path that can click, type or submit passes one gate that also
 * writes the action log, and controls the classifier cannot place are blocked in Prepare Only and
 * Review First. Each page-touching helper refuses to act without a ticket the gate issued, and
 * every decision, allowed or refused, lands in the action log with no page text or session token.
 */
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureActionLog, parseActionLogQuery, readActionLog } from '../../electron/services/autofill/action-log'
import {
  GateRefusedError,
  gateAnswer,
  gateFinalSubmit,
  issueTicket,
  requireTicket,
  setGateContext
} from '../../electron/services/autofill/portal/safety/action-gate'
import { actWithTicket, gateControlClick, gateQuestionSubmit, gateReadingWalkAddress, gateReadingWalkControl, gateScreenField, gateTaskActionClick, previewControlClick } from '../../electron/services/autofill/portal/safety/persist-gate'
import { clickAndFollowNewTab } from '../../electron/services/autofill/browser/transport'
import { applyBrowserDomAnswerAnimated, applyBrowserDomAnswers, clickBrowserNavElement, clickBrowserQuestionSubmit, runBrowserStepNavigation } from '../../electron/services/autofill/browser/step-submit'
import { runFillSteps } from '../../electron/services/autofill/input-driver'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'

const tab = { appName: 'AutoFill Desk', engine: 'app', url: 'https://lms.example.edu/course/12/quiz/3?token=SECRET' } as unknown as BrowserTabTarget
const signal = new AbortController().signal
const dir = mkdtempSync(join(tmpdir(), 'action-log-'))
let passed = 0
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('action-gate.test.ts')
  configureActionLog(dir)

  await test('a persisting control is refused in Prepare Only and Review First and ticketed where the policy allows it', () => {
    const submit = { id: 'E9', label: 'Submit Assignment', role: 'button', type: 'submit' }
    assert.equal(gateControlClick(submit, 'prepare-only').allowed, false)
    assert.equal(gateControlClick(submit, 'fill-and-review').allowed, false)
    assert.equal(gateControlClick(submit, 'fill-and-review').ticket, undefined, 'a refusal carries no ticket')
    const ok = gateControlClick(submit, 'fill-and-submit')
    assert.equal(ok.allowed, true)
    assert.ok(ok.ticket)
  })

  await test('Step by step resumes a started attempt before any answer exists, and never starts one, finishes one or submits all', () => {
    // A Moodle quiz's resume button is a POST form button: persist by structure, no label that names saving
    const resume = { id: 'E7', label: 'Continue your attempt', role: 'button', sendsChange: true }
    const at = (c: typeof resume, mode: 'submit-steps' | 'fill-and-review' | 'prepare-only', stage: string) => gateControlClick(c, mode, { stage }).allowed
    assert.equal(at(resume, 'submit-steps', 'before-solve'), true, 'resuming the student\'s own attempt is allowed')
    assert.equal(at(resume, 'submit-steps', 'after-solve'), false, 'once answers exist it is a whole-assignment control')
    assert.equal(at({ ...resume, label: 'Attempt quiz' }, 'submit-steps', 'before-solve'), false, 'starting a graded attempt is the student\'s')
    assert.equal(at({ ...resume, label: 'Start attempt' }, 'submit-steps', 'before-solve'), false)
    assert.equal(at({ ...resume, label: 'Finish attempt ...' }, 'submit-steps', 'before-solve'), false, 'finishing is the student\'s')
    assert.equal(at({ ...resume, label: 'Submit all and finish' }, 'submit-steps', 'before-solve'), false, 'submit all is the student\'s')
    // Fail closed: anything whose label does not read as continuing is the student's
    assert.equal(at({ ...resume, label: 'Re-attempt quiz' }, 'submit-steps', 'before-solve'), false, 'a new graded attempt on the same form')
    assert.equal(at({ ...resume, label: 'Nouvel essai du test' }, 'submit-steps', 'before-solve'), false, 'a start label in another language')
    assert.equal(at({ ...resume, label: '' , evidence: 'item-command' } as typeof resume, 'submit-steps', 'before-solve'), false, 'an unlabelled item command')
    assert.equal(at({ ...resume, evidence: 'toggle' } as typeof resume, 'submit-steps', 'before-solve'), false, 'a toggle')
    assert.equal(at({ ...resume, postsAnswers: true } as typeof resume, 'submit-steps', 'before-solve'), false, 'a form of answers')
    for (const m of ['prepare-only', 'fill-and-review'] as const) assert.equal(at(resume, m, 'before-solve'), false, m)
    assert.equal(gateControlClick({ ...resume, paymentForm: true }, 'submit-steps', { stage: 'before-solve' }).allowed, false, 'a payment is never pressed')
  })

  await test('a control the classifier cannot place is blocked in Prepare Only and Review First, allowed where the mode may persist', () => {
    const unplaced = { id: 'E4', label: 'Widget', role: 'button' }
    assert.equal(gateControlClick(unplaced, 'prepare-only').allowed, false)
    assert.equal(gateControlClick(unplaced, 'fill-and-review').allowed, false)
    assert.equal(gateControlClick(unplaced, 'submit-steps').allowed, true)
    assert.equal(gateControlClick(unplaced, 'fill-and-submit').allowed, true)
    // a plain link is navigation, not unknown: Review First still follows it
    assert.equal(gateControlClick({ id: 'E5', label: 'Week 3 reading', role: 'link', href: 'https://lms.example.edu/c/3' }, 'fill-and-review').allowed, true)
  })

  await test('an element the page read never listed is refused in every mode and still logged', () => {
    for (const m of ['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit'] as const) {
      assert.equal(gateTaskActionClick(undefined, m).allowed, false)
    }
  })

  await test('Step-by-Step submits a question block that holds its own submit control, never the whole page', () => {
    const block = { groupId: 'Q2', label: 'Submit Answer', heading: 'Question 2', scope: 'question' as const }
    const whole = { groupId: 'Q9', label: 'Submit Answer', heading: 'Quiz', scope: 'page' as const }
    assert.equal(gateQuestionSubmit(block, 'submit-steps').allowed, true)
    assert.equal(gateQuestionSubmit(whole, 'submit-steps').allowed, false)
    assert.equal(gateQuestionSubmit(block, 'fill-and-review').allowed, false)
  })

  await test('final submit and answers follow the mode table', () => {
    assert.equal(gateFinalSubmit('fill-and-submit').allowed, true)
    for (const m of ['prepare-only', 'fill-and-review', 'submit-steps'] as const) assert.equal(gateFinalSubmit(m).allowed, false, m)
    assert.equal(gateAnswer('prepare-only').allowed, false)
    assert.equal(gateAnswer('fill-and-review').allowed, true)
    assert.equal(gateAnswer('fill-and-review', { autosavingPage: true }).allowed, false)
  })

  await test('a screen-located field that reads as a submit or payment control is never touched', () => {
    assert.equal(gateScreenField('Submit', 'fill-and-review').allowed, false)
    assert.equal(gateScreenField('Pay now', 'fill-and-review').allowed, false)
    assert.equal(gateScreenField('Question 4: type your answer', 'fill-and-review', undefined, 'clear').allowed, true)
    assert.equal(gateScreenField('Question 4: type your answer', 'prepare-only', undefined, 'clear').allowed, false)
  })

  await test('a screen-located field on a page that saves as you type, or that cannot be watched, is held in Review first and Prepare only', () => {
    const q = 'Question 4: type your answer'
    for (const m of ['prepare-only', 'fill-and-review'] as const) {
      for (const page of ['saves', 'unwatched', undefined] as const) assert.equal(gateScreenField(q, m, undefined, page).allowed, false, `${m} ${page}`)
    }
    const saves = gateScreenField(q, 'fill-and-review', undefined, 'saves')
    assert.equal(saves.pageHold, true, 'the answer is worth keeping in a file')
    assert.match(saves.reason, /saves answers as they are typed.*prepared in a file/)
    assert.match(gateScreenField(q, 'fill-and-review', undefined, 'unwatched').reason, /cannot tell whether this page saves/)
    assert.equal(gateScreenField('Submit', 'fill-and-review', undefined, 'saves').pageHold, undefined, 'a saving control is not an answer')
    for (const m of ['fill-and-submit', 'submit-steps'] as const) {
      for (const page of ['saves', 'unwatched', undefined] as const) assert.equal(gateScreenField(q, m, undefined, page).allowed, true, `${m} ${page} keeps its rule`)
    }
  })

  await test('tickets: a forged object, another action or another control cannot pass', () => {
    assert.throws(() => requireTicket({ action: 'click', mode: 'fill-and-submit' }, 'click'), GateRefusedError)
    assert.throws(() => requireTicket(null, 'answer'), GateRefusedError)
    const t = issueTicket('click', 'fill-and-review', 'E7')
    requireTicket(t, 'click', 'E7')
    assert.throws(() => requireTicket(t, 'final-submit'), GateRefusedError)
    assert.throws(() => requireTicket(t, 'click', 'E8'), GateRefusedError)
  })

  await test('every page-touching helper refuses to act without a ticket', async () => {
    const none = undefined as never
    await assert.rejects(() => clickBrowserNavElement(tab, 'E1', signal, none), GateRefusedError)
    await assert.rejects(() => clickAndFollowNewTab(tab, 'E1', signal, none), GateRefusedError)
    await assert.rejects(() => clickBrowserQuestionSubmit(tab, 'Q1', signal, none), GateRefusedError)
    await assert.rejects(() => runBrowserStepNavigation(tab, 'final-submit', none), GateRefusedError)
    await assert.rejects(() => applyBrowserDomAnswers(tab, [{ id: 'f1', action: 'type', value: 'x', label: 'a' } as never], none), GateRefusedError)
    await assert.rejects(() => applyBrowserDomAnswerAnimated(tab, { id: 'f1', action: 'type', value: 'x', label: 'a' } as never, signal, none), GateRefusedError)
    await assert.rejects(() => runFillSteps({ ticket: none, steps: [], screen: { x: 0, y: 0, width: 1, height: 1 }, signal }), GateRefusedError)
    // a ticket for another action is no better
    const click = issueTicket('click', 'fill-and-submit')
    await assert.rejects(() => runBrowserStepNavigation(tab, 'final-submit', click), GateRefusedError)
    const answer = issueTicket('answer', 'fill-and-review')
    await assert.rejects(() => clickBrowserNavElement(tab, 'E1', signal, answer), GateRefusedError)
  })

  await test('the action log records allowed and refused decisions, newest first, without page text or tokens', () => {
    setGateContext({ path: 'mission', taskId: 'task-7', taskTitle: 'Quiz 3', url: 'https://lms.example.edu/course/12/quiz/3?token=SECRET#a' })
    gateControlClick({ id: 'E9', label: `Submit Assignment ${'x'.repeat(80)}`, role: 'button', type: 'submit' }, 'fill-and-review', { stage: 'after-solve' })
    gateFinalSubmit('fill-and-submit')
    setGateContext(null)
    const all = readActionLog({ taskId: 'task-7' })
    assert.equal(all.length, 2)
    assert.equal(all[0].action, 'final-submit', 'newest first')
    assert.equal(all[0].outcome, 'allowed')
    assert.equal(all[1].outcome, 'refused')
    assert.equal(all[1].stage, 'after-solve')
    assert.equal(all[1].mode, 'fill-and-review')
    assert.ok((all[1].label ?? '').length <= 60, 'a label is cut to 60 characters')
    assert.equal(all[1].url, 'https://lms.example.edu/course/12/quiz/3', 'no query or fragment')
    assert.ok(!JSON.stringify(all).includes('SECRET'))
    assert.equal(readActionLog({ taskId: 'task-7', outcome: 'refused' }).length, 1)
    assert.equal(readActionLog({ taskId: 'task-7', limit: 1 }).length, 1)
    assert.deepEqual(parseActionLogQuery({ taskId: 5, outcome: 'maybe', limit: 'x' }), {})
    assert.deepEqual(parseActionLogQuery({ taskId: 't', outcome: 'refused', limit: 3 }), { taskId: 't', outcome: 'refused', limit: 3 })
  })

  await test('a line cut short by a crash does not hide the rest of the saved log', () => {
    const before = readActionLog({ limit: 500 }).length
    appendFileSync(join(dir, 'actions.jsonl'), '{"ts":"2026-12-19T00:00:00.000Z","action":"cl')
    appendFileSync(join(dir, 'actions.jsonl'), '\n')
    gateFinalSubmit('fill-and-review')
    // An app restart empties the in-memory tail, so the saved file is all there is to read
    configureActionLog(dir)
    const after = readActionLog({ limit: 500 })
    assert.equal(after.length, before + 1, 'the entries around the torn line are still read')
    assert.equal(after[0].action, 'final-submit')
  })

  await test('a pre-check with previewControlClick leaves no line in the log and issues no ticket', () => {
    const before = readActionLog({ limit: 500 }).length
    const verdict = previewControlClick({ id: 'E2', label: 'Submit Assignment', role: 'button', type: 'submit' }, 'fill-and-review')
    assert.equal(verdict.allowed, false)
    assert.equal(readActionLog({ limit: 500 }).length, before)
    assert.equal('ticket' in verdict, false)
  })

  await test('the course reading clicks only what shows or hides the page, and only with the walk\'s ticket', () => {
    // NOT-20 review: outline, table-of-contents and navigator clicks go through the read-only rules
    const open = gateReadingWalkControl({ label: 'Week 3', role: 'treeitem', evidence: 'disclosure' }, { path: 'grounding', stage: 'course-outline' })
    assert.equal(open.allowed, true)
    assert.equal(actWithTicket(open.ticket, () => 'clicked'), 'clicked')
    assert.equal(gateReadingWalkControl({ label: 'Submit Assignment', role: 'button', evidence: 'disclosure' }).allowed, false, 'a control that submits is not a reading click, whatever its structure says')
    assert.equal(gateReadingWalkControl({ label: '', role: 'button' }).allowed, false, 'a control nothing places is left alone')
    assert.equal(gateReadingWalkAddress('https://lms.example.edu/course/12/materials').allowed, true)
    assert.equal(gateReadingWalkAddress('https://lms.example.edu/logout').allowed, false, 'a link that changes state is not opened')
    assert.equal(previewControlClick({ label: '', role: 'link', tag: 'a' }, 'fill-and-review').allowed, false, 'a script-driven link with no address and no label is not placed')
    assert.equal(previewControlClick({ label: '', role: 'link', tag: 'a', href: 'https://lms.example.edu/course/12' }, 'fill-and-review').allowed, true, 'an unlabelled link to a web address only navigates')
    // Email sweep: a message row is described with its own address, so a row that signs out is not opened
    assert.equal(gateReadingWalkControl({ label: '', role: 'row', href: 'https://mail.example.edu/logout', evidence: 'disclosure' }).allowed, false, 'a message row whose address signs out is not opened')
    assert.equal(gateReadingWalkControl({ label: '', role: 'row', href: 'https://mail.example.edu/thread/9', evidence: 'disclosure' }).allowed, true)
    // Class cards: a course entry the portal's course list named, a script-driven card with a long title
    const card = { label: 'STAT-401 Fall 2026 Statistics & Data Science STAT-401 · Applied', role: 'button' }
    assert.equal(gateReadingWalkControl(card).allowed, false, 'a card nothing places is left alone')
    assert.equal(gateReadingWalkControl({ ...card, evidence: 'disclosure' }).allowed, true, 'a matched course entry opens')
    assert.equal(gateReadingWalkControl({ ...card, label: 'Submit Assignment', evidence: 'disclosure' }).allowed, false, 'a saving label still blocks')
    assert.equal(gateReadingWalkControl({ ...card, evidence: 'disclosure', sendsChange: true }).allowed, false, 'a changing request still blocks')
    assert.throws(() => actWithTicket(undefined, () => 'clicked'), GateRefusedError)
  })

  rmSync(dir, { recursive: true, force: true })
  console.log(`PASS (${passed} checks)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
