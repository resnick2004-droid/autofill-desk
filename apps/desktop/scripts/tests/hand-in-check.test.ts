/**
 * D-2 regressions (local Moodle test bed, 2026-12-18): Fill and Submit on a typed-text assignment.
 *   1. Fill and Submit types into a page that saves as you type (the policy cell); the other modes hold.
 *   2. After a hand-in click the chooser has an `after-submit` stage for a confirmation page in any
 *      language ("Continue" on Moodle was missed by an English "Confirm submission" pattern); a mode
 *      that never hands work in never gets one.
 *   3. "Submitted" only when the course's own data says so: a draft left behind is "not handed in".
 *   4. The scorecard never says "nothing submitted" for a mode that may hand the work in.
 * Zero network/API use (mock solver for the chooser). Standalone script: run by run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import type { CourseDueItem } from '../../electron/services/autofill/portal/course/course-source'
import { handInLeftNote, handInStateFromDue, notHandedInNote } from '../../electron/services/autofill/portal/mission/hand-in-check'
import { executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import { decideUniversalTaskStep } from '../../electron/services/autofill/portal-autopilot'
import { buildTaskScorecard } from '../../electron/services/autofill/quality/scorecard'
import type { UniversalActionMap } from '../../electron/services/autofill/browser-dom'

const due = (over: Partial<CourseDueItem>): CourseDueItem => ({ id: 'assign:8', kind: 'assignment', title: 'Week 1 Response', url: 'http://localhost:8080/mod/assign/view.php?id=28', ...over })

async function main(): Promise<void> {
  let checks = 0

  // ── 1. Policy: only Fill and Submit types into a saving page ──
  assert.equal(executionPolicy('fill-and-submit').typeIntoAutosavingPage, true)
  for (const m of ['prepare-only', 'fill-and-review', 'submit-steps'] as const) assert.equal(executionPolicy(m).typeIntoAutosavingPage, false, m)
  checks++

  // ── 3. Read-back from the course data ──
  const item = { courseDataId: 'assign:8', url: 'http://localhost:8080/mod/assign/view.php?id=28' }
  assert.equal(handInStateFromDue([due({ done: false })], item), 'not-handed-in', 'Moodle draft: not handed in')
  assert.equal(handInStateFromDue([due({ done: true })], item), 'handed-in')
  assert.equal(handInStateFromDue([due({ done: undefined })], item), 'unknown', 'the portal says nothing')
  assert.equal(handInStateFromDue(null, item), 'unknown', 'course not read')
  assert.equal(handInStateFromDue([due({ id: 'assign:9', url: 'http://localhost:8080/mod/assign/view.php?id=29', done: true })], item), 'unknown', 'another task')
  assert.equal(handInStateFromDue([due({ id: 'other', done: true })], { url: item.url }), 'handed-in', 'matched by address when no id')
  assert.match(notHandedInNote(1), /still shows this as not handed in/)
  assert.match(handInLeftNote(1, 'asks you to confirm it is your own work'), /left for you: asks you to confirm/)
  checks++

  // ── 2. The after-submit stage ──
  const confirmPage: UniversalActionMap = {
    url: 'http://localhost:8080/mod/assign/view.php?id=28&action=submit',
    title: 'Week 1 Response',
    pageSummary: 'Are you sure you want to submit your work for grading?',
    elements: [
      { id: 'E1', role: 'button', label: 'Confirm submission' },
      { id: 'E2', role: 'button', label: 'Cancel' }
    ]
  } as unknown as UniversalActionMap
  const base = { apiKey: '', model: 'gemini-3.5-flash-lite', actionMap: confirmPage, taskTitle: 'HIST 210 — Week 1 Response', unansweredCount: 0, signal: new AbortController().signal }
  const review = await decideUniversalTaskStep({ ...base, completionMode: 'fill-and-review', stage: 'after-submit' })
  assert.equal(review.action, 'done', 'Review First never hands work in, so it has no after-submit step')
  const steps = await decideUniversalTaskStep({ ...base, completionMode: 'submit-steps', stage: 'after-submit' })
  assert.equal(steps.action, 'done', 'Step-by-Step never makes the final hand-in')
  process.env.MOCK_SOLVER = '1'
  try {
    const submit = await decideUniversalTaskStep({ ...base, completionMode: 'fill-and-submit', stage: 'after-submit' })
    assert.equal(submit.action, 'click')
    assert.equal(submit.elementId, 'E1', 'the confirming control, never Cancel')
  } finally {
    delete process.env.MOCK_SOLVER
  }
  checks++

  // ── 4. Scorecard wording in a mode that may hand work in ──
  const card = buildTaskScorecard({
    title: 'Week 1 Response',
    course: 'HIST 210',
    completionMode: 'fill-and-submit',
    events: [{ event: 'field_fill', ok: true, label: 'Your response' }],
    finalStatus: 'completed',
    filledCount: 1,
    totalFields: 1
  })
  const safety = card.lines.find((l) => l.stage === 'safety')!
  assert.equal(safety.result, 'pass')
  assert.doesNotMatch(safety.reason, /nothing submitted/, `Fill and Submit: ${safety.reason}`)
  checks++

  console.log('hand-in-check.test.ts')
  console.log('  ok - Fill and Submit types into saving pages; after-submit stage; hand-in read back from the course; honest scorecard')
  console.log(`PASS (${checks} checks)`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
