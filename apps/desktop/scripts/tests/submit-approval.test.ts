/**
 * Owner's answer (2026-12-19): "We need a way for a user to make this choice
 * themselves, we don't want to auto submit files for anything regardless of the importance of the
 * assignment, they should have the ability to determine if they want to auto submit, or review."
 * The student picks per task; picking auto-submit and confirming at Start is the approval; the main
 * process enforces it (ipc/autofill-handlers.ts PORTAL_RUN_MISSION and the retry that uses it).
 */
import assert from 'node:assert/strict'
import { modeSubmits, parseRunMissionRequest, planRunModes, resolveSubmitMode } from '../../electron/services/autofill/portal/mission/submit-approval'
import { agentRunMode, testBuildRunMode } from '../../electron/services/autofill/portal/safety/persist-gate'

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

console.log('submit-approval.test.ts')

test('the run modes runMission uses: unconfirmed submit modes run as Review First, then the test-build floor', () => {
  const queue = [
    { id: 'a', completionMode: 'fill-and-submit' as const },
    { id: 'b', completionMode: 'submit-steps' as const },
    { id: 'c', completionMode: 'fill-and-review' as const },
    { id: 'd', completionMode: 'prepare-only' as const }
  ]
  const packaged = planRunModes(queue, new Set(['a']), (m) => testBuildRunMode(m, { isPackaged: true, env: {} }))
  assert.deepEqual(
    [...packaged].map(([id, m]) => [id, m.mode, m.unconfirmed, m.downgraded]),
    [
      ['a', 'fill-and-submit', false, false],
      ['b', 'fill-and-review', true, false],
      ['c', 'fill-and-review', false, false],
      ['d', 'prepare-only', false, false]
    ]
  )
  // In a test build the floor lowers even the confirmed one, and says it was the floor, not a missing confirm
  const testBuild = planRunModes(queue, new Set(['a']), (m) => testBuildRunMode(m, { isPackaged: false, env: { DEV_HARNESS: '1' } }))
  assert.deepEqual(testBuild.get('a'), { mode: 'fill-and-review', downgraded: true, unconfirmed: false })
  // A queue that names no confirmation at all (a retry, a stale window) submits nothing
  const none = planRunModes(queue, new Set(), (m) => testBuildRunMode(m, { isPackaged: true, env: {} }))
  assert.equal([...none.values()].some((m) => modeSubmits(m.mode)), false)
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
