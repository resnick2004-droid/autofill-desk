/**
 * Owner's answer (2026-12-19, Hand-ins and tests): "We need a way for a user to make this choice
 * themselves, we don't want to auto submit files for anything regardless of the importance of the
 * assignment, they should have the ability to determine if they want to auto submit, or review."
 * The student picks per task; picking auto-submit and confirming at Start is the approval; the main
 * process enforces it (ipc/autofill-handlers.ts PORTAL_RUN_MISSION and the retry that uses it).
 */
import assert from 'node:assert/strict'
import { DEFAULT_COMPLETION_MODE } from '../../electron/services/autofill/policy/execution-policy'
import { modeSubmits, parseRunMissionRequest, resolveSubmitMode } from '../../electron/services/autofill/portal/mission/submit-approval'
import { agentRunMode } from '../../electron/services/autofill/portal/safety/persist-gate'

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

console.log('submit-approval.test.ts')

test('a new task starts on Review First', () => {
  assert.equal(DEFAULT_COMPLETION_MODE, 'fill-and-review')
})

test('a task on a submit mode runs as Review First unless the student confirmed that task', () => {
  const confirmed = new Set(['t-confirmed'])
  assert.deepEqual(resolveSubmitMode('fill-and-submit', 't-other', confirmed), { mode: 'fill-and-review', unconfirmed: true })
  assert.deepEqual(resolveSubmitMode('submit-steps', 't-other', confirmed), { mode: 'fill-and-review', unconfirmed: true })
  assert.deepEqual(resolveSubmitMode('fill-and-submit', 't-confirmed', confirmed), { mode: 'fill-and-submit', unconfirmed: false })
  assert.deepEqual(resolveSubmitMode('submit-steps', 't-confirmed', confirmed), { mode: 'submit-steps', unconfirmed: false })
})

test('a confirmation never lifts a task that was not asked to submit, and never lowers one', () => {
  for (const m of ['prepare-only', 'fill-and-review'] as const) {
    assert.deepEqual(resolveSubmitMode(m, 'x', new Set()), { mode: m, unconfirmed: false })
    assert.deepEqual(resolveSubmitMode(m, 'x', new Set(['x'])), { mode: m, unconfirmed: false })
  }
  assert.deepEqual([modeSubmits('prepare-only'), modeSubmits('fill-and-review'), modeSubmits('submit-steps'), modeSubmits('fill-and-submit')], [false, false, true, true])
})

test('the run request keeps only string ids and carries the confirm separately from the tasks to run', () => {
  assert.deepEqual(parseRunMissionRequest(undefined), { confirmedSubmitIds: [] })
  assert.deepEqual(parseRunMissionRequest({ itemIds: ['a', 7, ''], confirmedSubmitIds: ['a', null, 'b'] }), { itemIds: ['a'], confirmedSubmitIds: ['a', 'b'] })
  // the retry from a problem notice names only the task: no confirmation, so it runs as Review First
  assert.deepEqual(parseRunMissionRequest({ itemIds: ['a'] }), { itemIds: ['a'], confirmedSubmitIds: [] })
  assert.deepEqual(parseRunMissionRequest('fill-and-submit'), { confirmedSubmitIds: [] })
})

test('the test-build floor still lowers a confirmed submit mode', () => {
  assert.deepEqual(agentRunMode('fill-and-submit', false), { mode: 'fill-and-review', downgraded: true })
})

console.log(`PASS (${passed} checks)`)
