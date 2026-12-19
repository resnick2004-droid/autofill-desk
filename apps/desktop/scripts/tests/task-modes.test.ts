/**
 * Modes, task view and result (polish plan C5 interface side, C6, C7): the saved default mode
 * reaches work found later and never overwrites a task's own choice; Today's footer sentence says
 * whether anything will be sent for the modes selected (and in a test build that nothing is); the
 * one confirmation names the tasks; the step list never shows a step as done that the run did not
 * take; a finished task's result is built from the run's facts, not its note. Zero network.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PortalMissionItem } from '@copilot/shared'
import { AutoFillConfigStore } from '../../electron/services/autofill/config-store'
import {
  applyDefaultCompletionMode,
  buildTaskResult,
  draftStartOf,
  isDefaultCompletionMode,
  taskRanToAnEnd
} from '../../electron/services/autofill/portal/mission/task-outcome'
import { testBuildRunMode } from '../../electron/services/autofill/portal/safety/persist-gate'
import {
  fileToolsApply,
  heldBackLine,
  leftForYou,
  sendSentence,
  sourcesLine,
  submitConfirmWords,
  taskStepOf,
  taskStepStates,
  taskStepsFor,
  tasksSetToSubmit,
  whatWasDone,
  type TaskStepKey
} from '../../src/autofill/task-view-model'
import type { TestSuite } from './suites'

function item(p: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id'>): PortalMissionItem {
  return {
    title: `Task ${p.id}`,
    course: 'ECON 320',
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Quiz',
    workLane: 'fillable',
    dueLabel: '',
    summary: '',
    url: `https://lms.example.edu/q/${p.id}`,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...p
  }
}

const laneOf = (i: PortalMissionItem): string => i.workLane ?? 'fillable'

function defaultModeCases(): void {
  const known = new Set<string>()
  // The list as it stands when the student opens Settings: nothing has been seen yet
  const first = [item({ id: 'a' }), item({ id: 'b', completionMode: 'submit-steps' })]
  assert.equal(applyDefaultCompletionMode(first, known, () => 'fill-and-review'), 2)
  assert.equal(first[0].completionMode, 'fill-and-review')
  assert.equal(first[1].completionMode, 'fill-and-review', 'a new item takes the default whatever its finder set')

  // The student picks Prepare Only and sets one task to Step-by-Step on its row
  first[1].completionMode = 'submit-steps'
  let asked = 0
  const later = [
    ...first,
    item({ id: 'c' }),
    item({ id: 'd', workLane: 'copilot-prep' }),
    item({ id: 'e', bucket: 'note' }),
    item({ id: 'f', workLane: undefined })
  ]
  const n = applyDefaultCompletionMode(later, known, () => {
    asked += 1
    return 'prepare-only'
  })
  assert.equal(n, 2, 'only the new fill-in tasks take the default')
  assert.equal(asked, 1, 'the saved setting is read once per pass')
  assert.equal(later[0].completionMode, 'fill-and-review', 'a task already on the list keeps its mode')
  assert.equal(later[1].completionMode, 'submit-steps', 'a per-task choice is never overwritten')
  assert.equal(later[2].completionMode, 'prepare-only', 'work found later starts in the saved default')
  assert.equal(later[3].completionMode, 'fill-and-review', 'a deliverable has no page to fill: left alone')
  assert.equal(later[5].completionMode, 'prepare-only', 'an item with no lane yet is fill-in work')
  // Nothing new: nothing changes and the setting is not read
  assert.equal(applyDefaultCompletionMode(later, known, () => { throw new Error('read') }), 0)

  // Step-by-Step is a per-task option only, never a default
  assert.equal(isDefaultCompletionMode('fill-and-submit'), true)
  assert.equal(isDefaultCompletionMode('prepare-only'), true)
  assert.equal(isDefaultCompletionMode('submit-steps'), false)
  assert.equal(isDefaultCompletionMode('nope'), false)
}

function configCases(): void {
  const dir = mkdtempSync(join(tmpdir(), 'af-mode-config-'))
  try {
    const file = join(dir, 'config.json')
    const store = new AutoFillConfigStore('', file)
    assert.equal(store.getSettings().defaultCompletionMode, 'fill-and-review', 'Review First until the student chooses')
    assert.equal(store.update({ defaultCompletionMode: 'prepare-only' }).defaultCompletionMode, 'prepare-only')
    assert.equal(new AutoFillConfigStore('', file).getSettings().defaultCompletionMode, 'prepare-only', 'the choice is saved')
    const bad = store.update({ defaultCompletionMode: 'submit-steps' as never })
    assert.equal(bad.defaultCompletionMode, 'prepare-only', 'Step-by-Step is not accepted as a default')
    // A new install works in the app's own browser (roadmap A4); a saved choice is kept; a value
    // that is no browser falls back to the default
    assert.equal(store.getSettings().browserTransport, 'app-browser', "a new install uses the app's own browser")
    assert.equal(store.update({ browserTransport: 'student-browser' }).browserTransport, 'student-browser')
    assert.equal(new AutoFillConfigStore('', file).getSettings().browserTransport, 'student-browser', "the student's own choice is saved and kept")
    const other = join(dir, 'other.json')
    writeFileSync(other, JSON.stringify({ browserTransport: 'telepathy' }))
    assert.equal(new AutoFillConfigStore('', other).getSettings().browserTransport, 'app-browser')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function footerCases(): void {
  const list = [
    item({ id: '1', completionMode: 'fill-and-submit' }),
    item({ id: '2', completionMode: 'fill-and-submit' }),
    item({ id: '3', completionMode: 'fill-and-review' }),
    item({ id: '4', completionMode: 'prepare-only' }),
    item({ id: '5', completionMode: 'fill-and-submit', selected: false }),
    item({ id: '6', completionMode: 'fill-and-submit', workLane: 'copilot-prep' }),
    item({ id: '7', completionMode: 'fill-and-submit', url: '' })
  ]
  const submits = tasksSetToSubmit(list, laneOf)
  assert.deepEqual(submits.map((i) => i.id), ['1', '2'], 'only checked fill-in tasks set to Fill and Submit are sent')
  assert.equal(sendSentence(submits.length, false), '2 tasks will be submitted for you')
  assert.equal(sendSentence(1, false), '1 task will be submitted for you')
  assert.equal(sendSentence(0, false), 'Nothing will be submitted')
  assert.equal(sendSentence(0, true), 'Nothing will be submitted')
  const testBuild = sendSentence(2, true)
  assert.ok(testBuild.startsWith('Nothing will be submitted'), testBuild)
  assert.ok(/as Review First/.test(testBuild), testBuild)
  // Review First and Prepare Only alone: nothing is sent
  assert.equal(sendSentence(tasksSetToSubmit(list.filter((i) => i.completionMode !== 'fill-and-submit'), laneOf).length, false), 'Nothing will be submitted')

  const words = submitConfirmWords(submits, false)
  assert.equal(words.title, 'Submit these 2 tasks for you?')
  assert.equal(words.confirm, 'Start and submit 2')
  assert.ok(/test build/.test(submitConfirmWords(submits, true).body), 'a test build says nothing is sent')

  // The sentence agrees with the gate: a test build runs a submit mode as Review First
  const testEnv = { isPackaged: false, env: { DEV_HARNESS: '1' } }
  assert.equal(testBuildRunMode('fill-and-submit', testEnv).downgraded, true)
  assert.equal(testBuildRunMode('fill-and-submit', { isPackaged: true, env: {} }).downgraded, false)
}

function stepCases(): void {
  assert.equal(taskStepOf('reading-document'), 'course')
  assert.equal(taskStepOf('checking'), 'writing')
  assert.equal(taskStepOf('waiting'), null, 'a wait stays on the step it interrupted')
  assert.equal(taskStepOf('finding-work'), null, 'a sweep has no task step list')
  assert.deepEqual(taskStepsFor(item({ id: 'x' })), ['assignment', 'course', 'writing', 'filling', 'ready'])
  assert.deepEqual(taskStepsFor(item({ id: 'x', completionMode: 'prepare-only' })), ['assignment', 'course', 'writing', 'ready'])
  assert.deepEqual(taskStepsFor(item({ id: 'x', workLane: 'copilot-prep' })), ['assignment', 'course', 'writing', 'ready'])

  const steps = taskStepsFor(item({ id: 'x' }))
  const states = (cur: TaskStepKey | null, visited: TaskStepKey[]): string =>
    taskStepStates(steps, cur, new Set(visited)).map((s) => s.state[0]).join('')
  assert.equal(states('assignment', []), 'ctttt')
  assert.equal(states('course', ['assignment']), 'dcttt')
  // A maths quiz never reads the course: the line is not needed, never "done"
  assert.equal(states('filling', ['assignment', 'writing']), 'dsdct')
  // Grounding for a written answer happens after writing began: the line goes back, nothing is lost
  assert.equal(states('course', ['assignment', 'writing']), 'dcdtt')
}

function resultCases(): void {
  const review = item({ id: 'r', status: 'ready-review' })
  review.result = buildTaskResult(
    review,
    {
      ranAs: 'fill-and-review',
      heldBack: false,
      filled: 5,
      total: 6,
      prepared: 0,
      submitted: false,
      sources: [
        { title: 'Week 3 slides', sourceKind: 'slides' },
        { title: 'week 3 SLIDES', sourceKind: 'slides' },
        { title: 'Rubric', sourceKind: 'rubric' }
      ],
      draft: ''
    },
    1000
  )
  assert.deepEqual(review.result.sources.map((s) => s.title), ['Week 3 slides', 'Rubric'], 'sources once each, in order')
  assert.equal(whatWasDone(review), 'Filled 5 of 6 answers on the page')
  assert.equal(leftForYou(review), 'Check the answers and press Submit on the page.')
  assert.equal(sourcesLine(review), 'Week 3 slides · Rubric')
  assert.equal(heldBackLine(review), null)

  // Fill and Submit in a test build: ran as Review First, says so, nothing sent
  const held = item({ id: 'h', status: 'ready-review', completionMode: 'fill-and-submit' })
  held.result = buildTaskResult(held, { ranAs: 'fill-and-review', heldBack: true, filled: 3, total: 3, prepared: 0, submitted: false, sources: [], draft: '' }, 1)
  assert.ok(/You chose Fill and Submit/.test(heldBackLine(held) ?? ''), heldBackLine(held) ?? '')
  assert.ok(/ran as Review First: nothing was sent/.test(heldBackLine(held) ?? ''))

  // Prepare Only: nothing typed, the answers are in a file
  const prep = item({
    id: 'p',
    status: 'flagged',
    completionMode: 'prepare-only',
    deliverable: { kind: 'study-guide', folderPath: '/tmp/x', files: [{ label: 'Prepared answers (.txt)', path: '/tmp/x/a.txt', kind: 'docx' }], humanSteps: [] }
  })
  prep.result = buildTaskResult(prep, { ranAs: 'prepare-only', heldBack: false, filled: 0, total: 4, prepared: 4, submitted: false, sources: [], draft: '' }, 1)
  assert.equal(whatWasDone(prep), 'Worked out 4 answers into a file. Nothing was typed on the page')
  assert.equal(leftForYou(prep), 'Copy the answers from the file into the page, then submit it yourself.')
  assert.equal(fileToolsApply(prep), false, 'prepared answers are not a deliverable to rework')

  // A post drafted into a file (its editor stayed closed): paste it yourself
  const post = item({
    id: 'w',
    status: 'flagged',
    itemType: 'Discussion',
    deliverable: { kind: 'paper', folderPath: '/tmp/w', files: [{ label: 'Draft post (.txt)', path: '/tmp/w/p.txt', kind: 'docx' }], humanSteps: [] }
  })
  post.result = buildTaskResult(post, { ranAs: 'fill-and-review', heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: 'The Great Divergence began well before 1800.' }, 1)
  assert.equal(leftForYou(post), 'Paste your draft from the file into the page and post it yourself.')
  assert.equal(fileToolsApply(post), false)

  // A post typed into the page's own editor (Review First): read it there and post it yourself
  const typed = item({ id: 't', status: 'ready-review', itemType: 'Discussion' })
  typed.result = buildTaskResult(typed, { ranAs: 'fill-and-review', heldBack: false, filled: 1, total: 1, prepared: 0, submitted: false, sources: [], draft: 'Building on this thread, the archive shows…' }, 1)
  assert.equal(whatWasDone(typed), 'Wrote your post into the page’s editor')
  assert.equal(leftForYou(typed), 'Read your post in the page’s editor, then post it yourself.')

  // A recorded talk: the script is in the file; sources come from the deliverable when the form had none
  const video = item({
    id: 'v',
    status: 'ready-review',
    workLane: 'copilot-prep',
    deliverable: {
      kind: 'presentation',
      folderPath: '/tmp/v',
      files: [
        { label: 'Slide Deck (.pptx)', path: '/tmp/v/d.pptx', kind: 'pptx' },
        { label: 'Teleprompter Script (.md)', path: '/tmp/v/s.md', kind: 'script' }
      ],
      humanSteps: ['Record'],
      groundedSources: [{ title: 'Capstone rubric', sourceKind: 'rubric' }]
    }
  })
  video.result = buildTaskResult(video, { ranAs: 'fill-and-review', heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: '' }, 1)
  assert.equal(leftForYou(video), 'Record or give your talk; your script is in the file. Then upload what the page asks for.')
  // The result block reads the kind from the record (`result.fileKind`), as the files
  assert.equal(leftForYou({ ...video, result: { ...video.result!, fileKind: 'video-script' }, deliverable: { ...video.deliverable!, kind: 'video-script' } }), 'Record the video; your script is in the file. Then upload it on the page.')
  assert.deepEqual(video.result.sources.map((s) => s.title), ['Capstone rubric'])
  assert.equal(whatWasDone(video), 'Made 2 files: Slide Deck (.pptx), Teleprompter Script (.md)')
  assert.equal(fileToolsApply(video), true, 'a made deck keeps its teleprompter and change box')

  // Submitted for real (a packaged build in Fill and Submit)
  const sent = item({ id: 's', status: 'completed', completionMode: 'fill-and-submit' })
  sent.result = buildTaskResult(sent, { ranAs: 'fill-and-submit', heldBack: false, filled: 2, total: 2, prepared: 0, submitted: true, sources: [], draft: '' }, 1)
  assert.equal(leftForYou(sent), 'Nothing: it was submitted for you.')

  // A post's first lines, cut at a word
  const long = `${'The industrial revolution changed work. '.repeat(10)}`
  const start = draftStartOf(long, 80)
  assert.ok(start.endsWith('…') && start.length <= 81, start)
  assert.equal(draftStartOf('## Heading\n\n**Bold** text'), 'Heading Bold text')

  assert.equal(taskRanToAnEnd('ready-review'), true)
  assert.equal(taskRanToAnEnd('pending'), false, 'a stopped task has no result')
  assert.equal(taskRanToAnEnd('skipped'), false)
}

export const suite: TestSuite = {
  name: 'Modes, task view and result (default mode, footer sentence, step list, result block)',
  run: async () => {
    defaultModeCases()
    configCases()
    footerCases()
    stepCases()
    resultCases()
  }
}
