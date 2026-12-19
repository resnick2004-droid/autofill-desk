/**
 * Pages that save answers while you type (browser/autosave-guard.ts). A read-only capture of a real
 * WebAssign homework page (2026-12-10) showed answers stored 10 s after any question is touched, with
 * no Save click. Under the test-phase rule the app must not type into such pages: it prepares the
 * answers in a file instead. Synthetic fixtures for several platform styles (inline autosave code,
 * "saved at" status text, autosave-labelled elements) plus negatives (Save buttons, a plain
 * discussion page, a search box's `autosave` hint). Zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import {
  autosaveHoldNote,
  buildAutosaveProbeScript,
  classifyAutosaveSignals,
  parseAutosaveVerdict,
  prepareOnlyNote,
  preparedHoldNote,
  savePreparedAnswers,
  preparedAnswerText
} from '../../electron/services/autofill/browser/autosave-guard'
import { executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import type { TestSuite } from './suites'

function pureCases(): void {
  // The autosave rule is a gate of the execution policy (no hardcoded constant). Prepare Only, Review
  // First and Step-by-Step never type into a page that saves as you type; Fill and Submit does (D-2).
  for (const m of ['prepare-only', 'fill-and-review', 'submit-steps'] as const) {
    assert.equal(executionPolicy(m).typeIntoAutosavingPage, false, `${m}: autosaving pages are not typed into`)
  }
  assert.equal(executionPolicy('fill-and-submit').typeIntoAutosavingPage, true, 'Fill and Submit types into an autosaving page')

  const positives: Array<[string, Parameters<typeof classifyAutosaveSignals>[0]]> = [
    ['homework platform autosave manager', { scripts: ['if (window.HW) { var m = new HW.Assignment.AutosaveManager(assignment, { delay: 10000 }); }'], text: '' }],
    ['autosave setting', { scripts: ['window.quizConfig = { autoSave: true, interval: 30 };'], text: '' }],
    ['autosave call', { scripts: ['document.addEventListener("input", function(){ scheduleAutosave(); });'], text: '' }],
    ['quiz saved-at status', { scripts: [], text: 'Question 3 of 10   Quiz saved at 12:03pm   Submit Quiz' }],
    ['answers saved automatically', { scripts: [], text: 'Your answers are saved automatically as you work.' }],
    ['draft saved', { scripts: [], text: 'Draft saved' }],
    ['all changes saved', { scripts: [], text: 'All changes saved' }],
    ['autosave element', { scripts: [], text: '', elements: ['#autosave-status'] }]
  ]
  for (const [name, input] of positives) {
    const v = classifyAutosaveSignals(input)
    assert.equal(v.autosave, true, `autosave: ${name}`)
    assert.ok(v.signals.length > 0)
  }

  const negatives: Array<[string, Parameters<typeof classifyAutosaveSignals>[0]]> = [
    ['save buttons only', { scripts: ['function onSaveClick(){ form.submit(); }'], text: 'Save Progress   Submit Assignment   Practice Another Version' }],
    ['plain discussion page', { scripts: ['var D2L = window.D2L || {}; D2L.init({ lang: "en" });'], text: 'Start a New Thread  Subscribe  Week 16 discussion  Saved threads' }],
    ['word "save" in prose', { scripts: [], text: 'Remember to save your file before uploading. Saved searches.' }],
    ['unsaved changes warning', { scripts: ['window.onbeforeunload = function(){ return "You have unsaved changes"; };'], text: '' }]
  ]
  for (const [name, input] of negatives) {
    const v = classifyAutosaveSignals(input)
    assert.equal(v.autosave, false, `not autosave: ${name} (${v.signals.join('; ')})`)
  }

  assert.equal(parseAutosaveVerdict(''), null)
  assert.equal(parseAutosaveVerdict('{"signals":[]}'), null)
  assert.deepEqual(parseAutosaveVerdict('{"autosave":true,"signals":["a","b","c","d","e"]}'), { autosave: true, signals: ['a', 'b', 'c', 'd'] })

  assert.match(autosaveHoldNote(5, false), /saves answers as soon as they're typed.*didn't enter anything.*5 answers/)
  assert.match(autosaveHoldNote(1, false), /1 answer in a file/)
  assert.match(autosaveHoldNote(2, true), /the draft/)
  // Prepare Only takes the same path on every fillable page, with its own plain note
  assert.match(prepareOnlyNote(3, false), /^Prepare Only: nothing was entered on the page\. The app prepared 3 answers in a file/)
  assert.match(prepareOnlyNote(0, true), /prepared the draft in a file/)
  assert.equal(preparedHoldNote('autosave', 4, false), autosaveHoldNote(4, false))
  assert.equal(preparedHoldNote('prepare-only', 4, false), prepareOnlyNote(4, false))
  // A choice goes into the file as the option's text, never as the app's own option id
  const opts = [
    { id: 'af_3_0', label: 'Demand shifts  left' },
    { id: 'af_3_1', label: 'Supply shifts right' }
  ]
  assert.equal(preparedAnswerText('af_3_0', opts), 'Demand shifts left')
  assert.equal(preparedAnswerText('af_3_0, af_3_1', opts), 'Demand shifts left; Supply shifts right')
  assert.equal(preparedAnswerText('42.5', opts), '42.5')
  assert.equal(preparedAnswerText('af_3_0, something else', opts), 'af_3_0, something else')
  assert.equal(preparedAnswerText('typed answer', undefined), 'typed answer')
  // A checkbox the app would have ticked has no text of its own: the file says what to do
  assert.equal(preparedAnswerText('', undefined, 'checkbox'), 'Tick this box')
  assert.equal(preparedAnswerText('', undefined, 'text'), '')
}

function fileCase(): void {
  const dir = mkdtempSync(join(tmpdir(), 'af-autosave-'))
  try {
    const d = savePreparedAnswers({
      course: 'STAT 101',
      title: 'CH 4 Homework',
      answers: [
        { label: 'Are chi-square distributions symmetric or skewed?', value: 'Skewed right' },
        { label: 'Find the test statistic.\n(Round to two decimals.)', value: '7.81' }
      ],
      signals: ['page script sets up autosave'],
      baseDir: dir
    })
    const text = readFileSync(d.files[0].path, 'utf8')
    assert.match(d.files[0].path, /STAT 101 - CH 4 Homework.*CH 4 Homework - Prepared answers\.txt$/)
    assert.match(text, /did not enter them/)
    assert.match(text, /1\. Are chi-square distributions symmetric or skewed\?\n {3}Answer: Skewed right/)
    assert.match(text, /2\. Find the test statistic\. \(Round to two decimals\.\)\n {3}Answer: 7\.81/)
    assert.equal(d.humanSteps?.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function probeCases(win: BrowserWindow): Promise<void> {
  const probe = async (html: string): Promise<{ autosave: boolean; signals: string[] }> => {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const v = parseAutosaveVerdict(await win.webContents.executeJavaScript(buildAutosaveProbeScript()))
    assert.ok(v, 'probe returns a verdict')
    return v!
  }
  // Inline autosave code (guarded so it doesn't throw here)
  const hw = await probe(`<html><body><h1>CH 4 Homework</h1><input type="text" name="q1">
    <script>if (window.HW) { new HW.Assignment.AutosaveManager({}, { delay: 10000 }); }</script>
    <button>Save Progress</button><button>Submit Assignment</button></body></html>`)
  assert.equal(hw.autosave, true, hw.signals.join('; '))
  assert.match(hw.signals[0], /page script sets up autosave/)

  // Status text inside a same-origin frame
  const framed = await probe(`<html><body><iframe srcdoc="<p>Question 1</p><input name='a'><span>Quiz saved at 9:41am</span>"></iframe></body></html>`)
  assert.equal(framed.autosave, true, 'reads same-origin frames')

  // Autosave-labelled element
  const el = await probe(`<html><body><div id="AutoSave-Indicator"></div><textarea></textarea></body></html>`)
  assert.equal(el.autosave, true)

  // Negatives: a discussion editor page, and a search box with the browser's autosave hint
  const disc = await probe(`<html><body><h1>Week 16 Discussion</h1><button>Start a New Thread</button>
    <input type="search" autosave="site-search" name="q"><script>var cfg = { lang: 'en' };</script>
    <div contenteditable="true"></div><button>Post</button><button>Save Draft</button></body></html>`)
  assert.equal(disc.autosave, false, disc.signals.join('; '))
}

export const suite: TestSuite = {
  name: 'Autosave guard (pages that save as you type are never typed into; answers prepared in a file)',
  run: async (ctx) => {
    pureCases()
    fileCase()
    const win = ctx.newWindow()
    ctx.step?.('probeCases')
    await probeCases(win)
  }
}
