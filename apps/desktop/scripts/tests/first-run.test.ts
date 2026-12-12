/**
 * Problem states (polish plan C9): each problem state's one sentence and one button, derived only
 * from what the main process reports. Pure renderer models; zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { PORTAL_UNCHECKED_ITEM_TYPE, type AutoFillAttentionItem } from '@copilot/shared'
import { joinNames, problemsOf, waitWords, PROBLEM_ACTION_LABELS } from '../../src/autofill/components/problem-states'
import { ProgressPosition } from '../../electron/services/autofill/progress-position'
import type { TestSuite } from './suites'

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
  name: 'Problem states (one sentence and one button per problem)',
  run: async (c) => {
    c.step?.('problem sentences')
    problemStates()
    c.step?.('pause resume time')
    pauseCarriesResumeTime()
  }
}
