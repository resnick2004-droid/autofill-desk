/**
 * The first-week rehearsal and the tester kit (NOT-38 part rehearsal). Intents, from the captain's brief:
 *  - "Log every error, dead end, unclear word, silent wait over 2 minutes and free-tier stop"
 *  - a tester form for "task times, where they got stuck, minutes spent reading each result before
 *    they would hand it in", saved as files in "AutoFill tester sessions"
 *  - a simulated week: the Study clock moves a day at a time.
 * Page text and log lines below are shapes the app printed in the rehearsal's first runs.
 */
import assert from 'node:assert/strict'
import { advanceDevClockDays, devNow, resetDevClock } from '../../electron/services/autofill/dev-clock'
import { errorLines, isFreeTierStop, SilenceWatch, unclearWords } from '../rehearsal/findings'
import { emptyRecord, formHtml, recordMarkdown, safeName, SHEET_STEPS, taskSheetHtml } from '../tester-kit/pages'
import { describeError } from '../../electron/services/autofill/controller/helpers'
import { DailyQuotaExhaustedError } from '../../electron/services/autofill/rate-limit'
import { canvasInventoryReply, openEditorReply, postButtonReply } from '../../electron/services/autofill/eval/inventory-reply'
import type { TestSuite } from './suites'

function findings(): void {
  // A silent wait is a screen that did not change for more than two minutes
  let t = 0
  const w = new SilenceWatch(() => t)
  assert.equal(w.sample('Reading class 2 of 3'), false)
  t = 119_000
  assert.equal(w.sample('Reading class 2 of 3'), false)
  t = 121_000
  assert.equal(w.sample('Reading class 2 of 3'), true)
  t = 130_000
  assert.equal(w.sample('Reading class 3 of 3'), false, 'a changed screen starts the count again')

  // The app's own plain words are not flagged; machine words are
  assert.deepEqual(unclearWords('Find my classes\nIt works. The AI answered, and your key is saved on this computer.'), [])
  assert.deepEqual(unclearWords('Something went wrong\nRESOURCE_EXHAUSTED: 429 error'), ['RESOURCE_EXHAUSTED: 429 error'])
  assert.equal(unclearWords('Sorry, the engine failed to start').length, 1)
  const sentence = 'Digital technology is the steam engine of information societies, and computer moguls are its Rockefellers.'
  assert.deepEqual(unclearWords(sentence, true), [], 'a sentence of course material on a Study screen is not the app speaking')
  assert.equal(unclearWords('Study failed: engine', true).length, 1)

  // An error line in the app's log counts; graphics-driver chatter does not
  const log = ['[AutoFill] SUCCESS Mapped 3 class(es)', '[Electron:err] TypeError: Cannot read properties of undefined (reading \'aborted\')', 'ERROR:gpu_channel_manager.cc GPU process crashed']
  assert.deepEqual(errorLines(log), [log[1]])
  // The writing scorecard's ERROR line for a 134-word post against 150 asked is quality, not a fault
  assert.deepEqual(errorLines(['[AutoFill] ERROR [Scorecard] write: FAIL — covers 2/3; 134 words vs asked about 150 words (bucket B)']), [])

  // The free-tier stop is found in the words the app showed; the always-on "how much a free key covers" line is not a stop
  assert.equal(isFreeTierStop('The key is real, but its free allowance for today is used up. It is saved and works again tomorrow.'), true)
  assert.equal(isFreeTierStop('A free key covers roughly 10 to 20 homework tasks a day. When it runs out, the app says so and carries on the next day.'), false)
}

function testerKit(): void {
  const rec = emptyRecord('Sam Lee', 'December 20, 2026')
  rec.steps[0] = { minutes: '4', stuck: 'Could not find the key page', unclear: 'engine' }
  rec.steps[1] = { minutes: '3', stuck: '', unclear: '' }
  rec.steps[2] = { minutes: '7', stuck: '', unclear: '' }
  rec.results[0] = { name: rec.results[0].name, readMinutes: '3', handIn: 'Yes' }
  rec.results[1] = { name: rec.results[1].name, readMinutes: '4', handIn: 'After changes' }
  const md = recordMarkdown(rec)
  assert.match(md, /Total step time: 14 minutes/)
  assert.match(md, /Average reading time: 3\.5 minutes/)
  assert.match(md, /\| 1 \| .* \| 4 \| Could not find the key page \| engine \|/)
  assert.match(md, /ECON 101 Quiz 1 \| 4 \| After changes/)

  // A tester's name never becomes a path
  assert.equal(safeName('../../etc/passwd'), 'etcpasswd')
  assert.equal(safeName('  '), 'Tester')
  assert.equal(safeName('José Núñez'), 'José Núñez')

  // The sheet gives every step; the form has a time, a stuck and an unclear box per step, and a time and a verdict per result
  const sheet = taskSheetHtml()
  assert.equal((sheet.match(/<li>/g) ?? []).length, SHEET_STEPS.length)
  const form = formHtml('Sam Lee', 'December 20, 2026')
  assert.equal((form.match(/data-k="steps\.\d+\.(minutes|stuck|unclear)"/g) ?? []).length, SHEET_STEPS.length * 3)
  assert.equal((form.match(/data-k="results\.\d+\.(readMinutes|handIn)"/g) ?? []).length, rec.results.length * 2)
  assert.ok(!formHtml('<b>x</b>', 'd').includes('<h1>Tester: <b>'), 'a tester name is escaped')
}

function studyClock(): void {
  resetDevClock()
  const t0 = Date.now()
  const moved = advanceDevClockDays(1)
  assert.ok(Math.abs(moved - (t0 + 86_400_000)) < 1000)
  assert.ok(devNow() - Date.now() >= 86_399_000)
  assert.throws(() => advanceDevClockDays(-1))
  assert.throws(() => advanceDevClockDays(Number.NaN))
  resetDevClock()
  assert.ok(Math.abs(devNow() - Date.now()) < 1000)
}

/** Rehearsal run 4: a task that failed with "Turbo Engine is overloaded" while the key's other engine was used up for the day. */
function freeTierWords(): void {
  const inFiveHours = Date.now() + 5 * 3600_000 + 10_000
  assert.equal(
    describeError(new DailyQuotaExhaustedError(inFiveHours, 'primary key'), 'gemini-3.5-flash'),
    "Today's free AI allowance is used up. It comes back in 5h 00m, and the work carries on then."
  )
  const busy = Object.assign(new Error('503 UNAVAILABLE: high demand'), { dailyResetAt: inFiveHours })
  assert.equal(
    describeError(busy, 'gemini-3.5-flash-lite'),
    "Part of today's free AI allowance is used up and the rest is busy right now. Try again in a few minutes; the allowance comes back in 5h 00m."
  )
  assert.equal(describeError(new Error('503 UNAVAILABLE: high demand'), 'gemini-3.5-flash-lite'), 'Turbo Engine is overloaded right now — wait a moment and try again.')
}

/** Class finding on the practice Canvas dashboard without a model (the captain's no-live-key stage). */
function inventoryReply(): void {
  const prompt = [
    '<portal_links>',
    '[L1] "Dashboard" -> http://localhost:3000/ (nav)',
    '[L2] "ECON-101 Principles of Economics" -> http://localhost:3000/courses/4 (card)',
    '[L3] "ECON-101 Principles of Economics" -> http://localhost:3000/courses/4 (title)',
    '[L4] "Grades" -> http://localhost:3000/courses/4/grades (nav)',
    '[L5] "SOC-201 Introduction to Sociology" -> http://localhost:3000/courses/5?x=1 (card)',
    '</portal_links>'
  ].join('\n')
  assert.deepEqual(JSON.parse(canvasInventoryReply(prompt)), {
    courses: [
      { name: 'ECON-101 Principles of Economics', courseUrl: 'http://localhost:3000/courses/4', termStatus: 'active' },
      { name: 'SOC-201 Introduction to Sociology', courseUrl: 'http://localhost:3000/courses/5?x=1', termStatus: 'active' }
    ]
  })
  assert.deepEqual(JSON.parse(canvasInventoryReply('<portal_links>\n(none)\n</portal_links>')), { courses: [] })
}

function postReply(): void {
  const page = (rows: string[]): string => ['x', '<interactive_elements>', ...rows, '</interactive_elements>'].join('\n')
  assert.deepEqual(JSON.parse(postButtonReply(page(['[E3] (link) "Reply"', '[E7] (button) "Post Reply"']))), { action: 'click', elementId: 'E7', reason: 'the answer is written; post it' })
  assert.equal(JSON.parse(postButtonReply(page(['[E3] (link) "Reply"', '[E4] (button) "Cancel"']))).action, 'done')
}

/** Rehearsal run 12: a Canvas text-entry assignment shows its editor only after "Start Assignment", which the stand-in's answer to the open-the-editor step must press. */
function startAssignment(): void {
  const page = (rows: string[]): string => ['x', '<interactive_elements>', ...rows, '</interactive_elements>'].join('\n')
  assert.deepEqual(JSON.parse(openEditorReply(page(['[E1] (link) "Grades"', '[E2] (button) "Start Assignment"']))), { action: 'click', elementId: 'E2', reason: 'it opens the place to write' })
  assert.equal(JSON.parse(openEditorReply(page(['[E1] (link) "Grades"']))).action, 'done')
}

export const suite: TestSuite = {
  name: 'First-week rehearsal findings, tester kit pages and the Study clock',
  run: async (c) => {
    c.step?.('findings')
    findings()
    c.step?.('tester kit')
    testerKit()
    c.step?.('free-tier words')
    freeTierWords()
    c.step?.('inventory reply')
    inventoryReply()
    c.step?.('post reply')
    postReply()
    c.step?.('start assignment')
    startAssignment()
    c.step?.('study clock')
    studyClock()
  }
}
