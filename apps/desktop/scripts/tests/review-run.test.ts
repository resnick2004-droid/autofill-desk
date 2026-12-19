/**
 * Defects from a live Review First run (a discussion post; an upload-folder project built as a deck
 * and a script; a paper built as a .docx), each fixed generally:
 *  - the live scorecard of a task that ended on the file path reports it as the deliverable it was;
 *  - the task's result record carries the files it made, never claims page fields for a file-only
 *    task, and keeps a writing task's whole text (bounded) for the copy buttons;
 *  - a deliverable's folder is the course and the assignment's own title, and a second run replaces
 *    the first run's files there (only files this code wrote);
 *  - Start never redoes finished work; "Do it again" runs a finished task by name;
 *  - the row's chips never repeat the title, and kind and importance have a slot each;
 *  - one seam for the deliverables root, so test launchers never write into Documents;
 *  - a paper's note names no recording step.
 * Zero network.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { isTaskFinished, studentStepSentence, type DeliverableStudentStep, type PortalMissionItem } from '@copilot/shared'
import { deliverablesRoot, DELIVERABLES_DIR_ENV } from '../../electron/services/autofill/portal/deliver/deliverables-root'
import { deliverableFolderName, writeDeliverableFiles, type DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  boundCoverage,
  boundWrittenTexts,
  buildTaskResult,
  deliverableIsPresented,
  deliverableReadyNote,
  selectRunQueue,
  WRITTEN_TEXT_MAX_CHARS
} from '../../electron/services/autofill/portal/mission/task-outcome'
import { saveWritingDraft } from '../../electron/services/autofill/portal/writing/open-writing'
import { eventsOfThisTask } from '../../electron/services/autofill/quality/live-scorecard'
import { buildTaskScorecard, type TaskRunEvidence } from '../../electron/services/autofill/quality/scorecard'
import {
  copyAllText,
  coverageLineOf,
  fileStepLinesOf,
  leftForYou,
  madeFilesOf,
  madeFolderOf,
  resultCheckLinesOf,
  resultNoteOf,
  whatWasDone,
  writtenTextsOf
} from '../../src/autofill/task-view-model'
import {
  importanceChipOf,
  lastRunWords,
  startButtonOf,
  startCountWords,
  tasksToStart,
  toDoCountsOf,
  toDoWords,
  typeChipOf,
  workKindOf
} from '../../src/autofill/today-model'
import type { TestSuite } from './suites'

function item(p: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id'>): PortalMissionItem {
  return {
    title: `Task ${p.id}`,
    course: 'ECON 320',
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    workLane: 'fillable',
    dueLabel: '',
    summary: '',
    url: `https://lms.example.edu/a/${p.id}`,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...p
  }
}

const DECK_FILES = [
  { label: 'Slide Deck (.pptx)', path: '/x/Final Project - Slides.pptx', kind: 'pptx' as const },
  { label: 'Teleprompter Script (.md)', path: '/x/Final Project - Speaker Script.md', kind: 'script' as const }
]

function scorecardCases(): void {
  // The project task: the app tried the writing path first (an editor was revealed), then built a
  // deck and a script. The files decide what it ran as.
  const run: TaskRunEvidence = {
    title: 'Final Project',
    course: 'ECON 320',
    dueLabel: 'Fri',
    completionMode: 'fill-and-review',
    workLane: 'copilot-prep',
    events: [
      { event: 'writing_reveal', outcome: 'revealed' },
      { event: 'deliverable_built', kind: 'presentation', files: DECK_FILES.map((f) => f.label) },
      { event: 'deliverable_integrity', checked: 12, findings: [] }
    ],
    deliverable: { kind: 'presentation', files: DECK_FILES, humanSteps: [] },
    finalStatus: 'ready-review',
    filledCount: 0,
    totalFields: 0
  }
  const card = buildTaskScorecard(run)
  const classify = card.lines.find((l) => l.stage === 'classify')!
  const render = card.lines.find((l) => l.stage === 'render')!
  assert.ok(/task type presentation/.test(classify.reason) && !/open-writing/.test(classify.reason), `classify: ${classify.reason}`)
  assert.notEqual(render.result, 'n/a', `render must judge the built files: ${render.reason}`)
  assert.ok(render.reason.includes('Slide Deck (.pptx)') && render.reason.includes('2 files'), `render names the files: ${render.reason}`)
  // A writing task saved as a draft file stays open writing (no deliverable_built event)
  const draft = buildTaskScorecard({
    ...run,
    events: [{ event: 'writing_draft_only', drafted: true }],
    deliverable: { kind: 'paper', files: [{ label: 'Draft post (.txt)', kind: 'docx' }], humanSteps: [] }
  })
  assert.ok(/open-writing/.test(draft.lines.find((l) => l.stage === 'classify')!.reason))
}

/** Tasks run back to back: the task before's last events are not this task's (seen live: a post scored as the paper before it). */
function taskEventCases(): void {
  const t0 = Date.parse('2026-12-12T10:00:00.000Z')
  const at = (ms: number): string => new Date(t0 + ms).toISOString()
  const events = [
    { ts: at(-60_000), event: 'task_open', title: 'Paper' },
    { ts: at(-400), event: 'deliverable_integrity', checked: 19, findings: [] },
    { ts: at(-300), event: 'deliverable_built', kind: 'paper', files: ['Paper Draft (.docx)'] },
    { ts: at(-200), event: 'scorecard', title: 'Paper' },
    { ts: at(50), event: 'task_open', title: 'Discussion' },
    { ts: at(900), event: 'writing_reveal', outcome: 'revealed' },
    { ts: at(2000), event: 'field_fill', ok: true }
  ]
  const mine = eventsOfThisTask(events, t0)
  assert.deepEqual(mine.map((e) => e.event), ['task_open', 'writing_reveal', 'field_fill'], 'nothing of the task before')
  const card = buildTaskScorecard({ title: 'Discussion', course: 'ECON 320', events: mine, finalStatus: 'ready-review', filledCount: 2, totalFields: 2 } as TaskRunEvidence)
  const render = card.lines.find((l) => l.stage === 'render')
  assert.ok(render && !/Paper Draft/.test(render.reason), 'the post is not scored with the paper’s file')
  // A first task (no scorecard before it) keeps everything since its start
  assert.equal(eventsOfThisTask(events.slice(4), t0).length, 3)
  // The second of slack still holds for a task whose own first event is stamped just before its start
  assert.equal(eventsOfThisTask([{ ts: at(-500), event: 'task_open', title: 'Only' }], t0).length, 1)
}

function resultRecordCases(): void {
  // A file-only task: the record carries the files, and nothing claims page fields were filled
  const project = item({
    id: 'p',
    title: 'Final Project',
    workLane: 'copilot-prep',
    status: 'ready-review',
    deliverable: { kind: 'presentation', folderPath: '/x', files: DECK_FILES, humanSteps: [] }
  })
  const r = buildTaskResult(project, { ranAs: 'fill-and-review', heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: '' }, 1)
  assert.equal(r.files?.length, 2)
  assert.equal(r.folderPath, '/x')
  assert.equal(r.fileKind, 'presentation')
  assert.equal(r.filled, 0)
  assert.equal(r.total, 0)
  project.result = r
  assert.deepEqual(madeFilesOf({ ...project, deliverable: undefined }), DECK_FILES, 'the result block builds from the record')
  assert.equal(madeFolderOf({ ...project, deliverable: undefined }), '/x')
  assert.equal(whatWasDone(project), 'Made 2 files: Slide Deck (.pptx), Teleprompter Script (.md)')

  // A post saved to a file (no editor): the draft file is in the record too
  const root = mkdtempSync(join(tmpdir(), 'af-review-run-'))
  try {
    const saved = saveWritingDraft({ course: 'ECON 320', title: 'Week 16 Reflection', subject: '', body: 'My post.', task: { isWriting: true, kind: 'discussion' } as never, baseDir: root })
    const post = item({ id: 'w', status: 'flagged', deliverable: saved })
    const rp = buildTaskResult(post, { ranAs: 'fill-and-review', heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: 'My post.' }, 1)
    assert.equal(rp.files?.[0]?.path, saved.files[0].path)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // A discussion post typed into the editor: the whole text per writing field, markup as shown
  const written = [
    { label: 'Subject', value: 'Biggest takeaway', kind: 'text' },
    { label: 'Your reply', value: '**Bold** point.\n\n- one\n- two\n\nSee [the reading](https://example.org/r).', kind: 'contenteditable' }
  ]
  const discussion = item({ id: 'd', title: 'Week 16: What Was Your Biggest Takeaway', status: 'ready-review' })
  const rd = buildTaskResult(
    discussion,
    { ranAs: 'fill-and-review', heldBack: false, filled: 2, total: 2, prepared: 0, submitted: false, sources: [], draft: 'x', written },
    1
  )
  assert.equal(rd.written?.length, 2)
  assert.equal(rd.written?.[0].text, 'Biggest takeaway')
  assert.ok(!rd.written?.[1].text.includes('**') && rd.written?.[1].text.includes('• one'), `rich text as shown: ${rd.written?.[1].text}`)
  assert.equal(rd.files, undefined, 'no file, no files in the record')
  discussion.result = rd
  assert.equal(writtenTextsOf(discussion).length, 2)
  assert.ok(copyAllText(discussion).startsWith('Subject\n\nBiggest takeaway\n\nYour reply\n\n'))
  assert.ok(/copy your text from here/.test(leftForYou(discussion)))
  // Bounded: 40 000 characters a task, the last text cut at a word and marked
  const long = boundWrittenTexts([{ label: 'Body', value: 'word '.repeat(10_000) }, { label: 'More', value: 'never kept' }])
  assert.ok(long.cut && long.written.length === 1 && long.written[0].text.length <= WRITTEN_TEXT_MAX_CHARS + 1 && long.written[0].text.endsWith('…'))
}

function blueprint(title: string, kind: DeliverableBlueprint['kind'] = 'presentation'): DeliverableBlueprint {
  return {
    title,
    subtitle: 'ECON 320',
    kind,
    slides: kind === 'paper' ? [] : [{ heading: 'One', bullets: ['A point.'], speakerNotes: 'Say it.' } as DeliverableBlueprint['slides'][number]],
    sections: kind === 'paper' ? [{ heading: 'Intro', paragraphs: ['Text.'] } as DeliverableBlueprint['sections'][number]] : [],
    citations: [],
    humanStepsRemaining: ['Upload it.']
  }
}

function folderCases(): void {
  const root = mkdtempSync(join(tmpdir(), 'af-deliv-folder-'))
  try {
    // Two runs of one assignment: the model's titles differ, the folder does not
    const first = writeDeliverableFiles(blueprint('Kenya M-Pesa: A Mobile Money Revolution'), 'ECON 320', root, { assignmentTitle: 'Final Project' })
    assert.equal(basename(first.folderPath), deliverableFolderName('ECON 320', 'Final Project'))
    writeFileSync(join(first.folderPath, 'my notes.txt'), 'the student’s own file', 'utf8')
    const second = writeDeliverableFiles(blueprint('Mobile Money and Inclusion in East Africa'), 'ECON 320', root, { assignmentTitle: 'Final Project' })
    assert.equal(second.folderPath, first.folderPath, 'a second run writes into the same folder')
    assert.equal(readdirSync(root).length, 1, 'one folder for the assignment')
    const names = readdirSync(second.folderPath).filter((n) => !n.startsWith('.'))
    assert.ok(names.includes('my notes.txt'), 'a file this code did not write is never removed')
    for (const f of first.files) assert.ok(!existsSync(f.path), `the first run's ${basename(f.path)} is replaced`)
    for (const f of second.files) assert.ok(existsSync(f.path))
    const stored = JSON.parse(readFileSync(join(second.folderPath, '.blueprint.json'), 'utf8')) as { files: Array<{ name: string; kind: string }> }
    assert.deepEqual(stored.files.map((f) => f.name).sort(), second.files.map((f) => basename(f.path)).sort())

    // A folder from before the list was kept: the names this code gives the stored title's files go
    const legacy = join(root, 'ECON 320 - Old Paper')
    const old = writeDeliverableFiles(blueprint('Old Model Title', 'paper'), 'ECON 320', undefined, { exactFolderPath: legacy })
    const bpPath = join(legacy, '.blueprint.json')
    const raw = JSON.parse(readFileSync(bpPath, 'utf8')) as Record<string, unknown>
    delete raw.files
    writeFileSync(bpPath, JSON.stringify(raw), 'utf8')
    const again = writeDeliverableFiles(blueprint('New Model Title', 'paper'), 'ECON 320', undefined, { exactFolderPath: legacy })
    assert.equal(again.folderPath, legacy, 'exactFolderPath (Refine, the eval) is kept')
    assert.ok(!existsSync(old.files[0].path) && existsSync(again.files[0].path), 'the legacy paper is replaced by the new one')

    // A file the student changed after the app wrote it is theirs: a rerun never removes it
    const third = writeDeliverableFiles(blueprint('A Third Title For The Same Project'), 'ECON 320', root, { assignmentTitle: 'Final Project' })
    const edited = third.files[0].path
    const later = new Date(Date.now() + 60_000)
    utimesSync(edited, later, later)
    const fourth = writeDeliverableFiles(blueprint('A Fourth Title, Again Different'), 'ECON 320', root, { assignmentTitle: 'Final Project' })
    assert.ok(existsSync(edited), 'the file the student changed is kept')
    for (const f of third.files.slice(1)) assert.ok(!existsSync(f.path), `the untouched ${basename(f.path)} of the earlier run is replaced`)
    for (const f of fourth.files) assert.ok(existsSync(f.path))

    // No assignment title given (older callers): the blueprint's title, as before
    const plain = writeDeliverableFiles(blueprint('Standalone'), 'ECON 320', root)
    assert.equal(basename(plain.folderPath), 'ECON 320 - Standalone')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function rootCases(): void {
  assert.equal(deliverablesRoot({}), join(homedir(), 'Documents', 'AutoFill Deliverables'))
  assert.equal(deliverablesRoot({ [DELIVERABLES_DIR_ENV]: '/tmp/af-test-root' }), '/tmp/af-test-root')
  assert.equal(deliverablesRoot({ [DELIVERABLES_DIR_ENV]: 'relative/path' }), join(homedir(), 'Documents', 'AutoFill Deliverables'), 'a relative path is not taken')
  // This test run itself writes into a throwaway root (test-autofill.ts)
  assert.ok(!deliverablesRoot().startsWith(join(homedir(), 'Documents')), `test run root: ${deliverablesRoot()}`)
}

function startCases(): void {
  const done = { ranAs: 'fill-and-review' as const, filled: 2, total: 2, prepared: 0, submitted: false, sources: [], finishedAt: 1 }
  const items = [
    item({ id: 'review', status: 'ready-review', result: done }),
    item({ id: 'prepared', status: 'flagged', result: { ...done, filled: 0, prepared: 3 } }),
    item({ id: 'asks', status: 'flagged', questionNeeded: { where: 'a board' }, result: { ...done, filled: 0 } }),
    item({ id: 'todo', status: 'pending' }),
    item({ id: 'failed', status: 'error', result: { ...done, filled: 0 } }),
    item({ id: 'unchecked', status: 'pending', selected: false })
  ]
  assert.deepEqual(items.map(isTaskFinished), [true, true, false, false, false, false])
  const ui = tasksToStart(items).map((i) => i.id)
  const main = selectRunQueue(items).map((i) => i.id)
  assert.deepEqual(ui, ['asks', 'todo', 'failed'], 'Start leaves finished work out')
  assert.deepEqual(main, ui, 'what the footer counts is what the main process runs')
  assert.deepEqual(selectRunQueue(items, { itemIds: ['review'] }).map((i) => i.id), ['review'], 'a finished task runs again only by name')
  assert.deepEqual(selectRunQueue(items, { itemIds: ['unchecked'] }).map((i) => i.id), ['unchecked'])
  assert.deepEqual(startButtonOf(0, 0), { label: 'Nothing left to start', primary: false, disabled: true })
  assert.deepEqual(startButtonOf(2, 3), { label: 'Start 2 tasks', primary: true, disabled: false })
  assert.equal(startButtonOf(0, 1).disabled, true)
  assert.equal(startCountWords(0, 0, 2), '2 waiting for you')
  assert.equal(startCountWords(1, 3, 2), '3 still to start, 1 checked · 2 waiting for you')
}

/**
 * One meaning of "to do" (the tasks the student still has to act on) on every surface: the header,
 * the To do tab, the sidebar badge, the footer and the line after a run use the same counts.
 */
function toDoCountCases(): void {
  const done = { ranAs: 'fill-and-review' as const, filled: 2, total: 2, prepared: 0, submitted: false, sources: [], finishedAt: 1 }
  // The live case: a run left two tasks ready for review, nothing else on the list
  const afterRun = [item({ id: 'a', status: 'ready-review', result: done }), item({ id: 'b', status: 'ready-review', result: done }), item({ id: 'c', status: 'completed' })]
  const c = toDoCountsOf(afterRun)
  assert.deepEqual(c, { toDo: 2, waiting: 2, stillToStart: 0, ready: 2, needsYou: 0, failed: 0 }, 'a submitted task is not to do; two waiting ones are')
  assert.equal(toDoWords(c), '2 to do, all waiting for you')
  assert.equal(lastRunWords(c), '2 to do, all waiting for you — 2 ready for you to check', 'the after-run line says the same 2 as the tab and the badge')
  assert.equal(startCountWords(0, c.stillToStart, c.waiting), '2 waiting for you')
  // A mixed list: the parts add up to the to-do count
  const mixed = [
    ...afterRun,
    item({ id: 'p', status: 'pending' }),
    item({ id: 'e', status: 'error', result: { ...done, filled: 0 } }),
    item({ id: 'f', status: 'flagged', result: { ...done, filled: 0, prepared: 3 } }),
    item({ id: 'alert', bucket: 'alert' as PortalMissionItem['bucket'] })
  ]
  const m = toDoCountsOf(mixed)
  assert.equal(m.toDo, 5)
  assert.equal(m.waiting + m.stillToStart, m.toDo)
  assert.equal(m.waiting, 3, 'ready for review and prepared into a file both wait for the student')
  assert.equal(toDoWords(m), '5 to do: 3 waiting for you, 2 still to start')
  assert.equal(lastRunWords(m), '5 to do: 3 waiting for you, 2 still to start — 2 ready for you to check · 1 needs you · 1 didn’t finish')
  assert.equal(toDoWords(toDoCountsOf([])), 'Nothing to do')
  assert.equal(lastRunWords(toDoCountsOf([item({ id: 'x' })])), '', 'a run that left nothing says nothing')
}

const PDF_STEP: DeliverableStudentStep = { kind: 'convert-file', fileLabel: 'Paper (.docx)', filePath: '/x/Paper.docx', from: 'docx', to: 'pdf', requirement: 'Submit your paper as a PDF' }

/** A stated file type the app does not build: carried into the record, said from its structure. */
function fileStepCases(): void {
  assert.equal(studentStepSentence(PDF_STEP), 'The instructions ask for a PDF: save the Word file as PDF before you upload it.')
  // Any from/to pair has words, and none comes from the requirement's own text
  assert.equal(
    studentStepSentence({ ...PDF_STEP, from: 'pptx', to: 'ppt', requirement: 'zzz unrelated words' }),
    'The instructions ask for an older PowerPoint file (.ppt): save the PowerPoint file as PowerPoint 97–2004 (.ppt) before you upload it.'
  )
  assert.equal(
    studentStepSentence({ ...PDF_STEP, to: 'google-docs' }),
    'The instructions ask for a Google Doc: upload the Word file to Google Drive and open it in Google Docs before you share it.'
  )
  assert.equal(studentStepSentence({ ...PDF_STEP, to: 'pages' }), 'The instructions ask for a .pages file: save the Word file as .pages before you upload it.')
  for (const to of ['pdf', 'doc', 'odt', 'rtf', 'txt', 'ppt', 'google-docs', 'google-slides', 'xyz']) {
    for (const from of ['docx', 'pptx'] as const) {
      const line = studentStepSentence({ ...PDF_STEP, from, to, requirement: 'REQUIREMENT TEXT' })
      assert.ok(!line.includes('REQUIREMENT TEXT') && !line.includes('undefined') && line.endsWith('.'), line)
    }
  }

  // The record carries the steps from the deliverable; the note and "Left for you" say them
  const paperFiles = [{ label: 'Paper (.docx)', path: '/x/Paper.docx', kind: 'docx' as const }]
  const deliverable = { kind: 'paper' as const, folderPath: '/x', files: paperFiles, humanSteps: [], studentSteps: [PDF_STEP, { ...PDF_STEP }] }
  const it = item({ id: 'paper', workLane: 'copilot-prep', status: 'ready-review', deliverable })
  const facts = { ranAs: 'fill-and-review' as const, heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: '' }
  const r = buildTaskResult(it, facts, 5)
  assert.deepEqual(r.studentSteps, [PDF_STEP, PDF_STEP])
  const note = deliverableReadyNote(deliverable, { todoChecklist: false })
  assert.ok(note.endsWith('The instructions ask for a PDF: save the Word file as PDF before you upload it.'), note)
  assert.equal(note.split('ask for a PDF').length, 2, 'two files converted the same way are said once')
  const withRecord = { ...it, result: r }
  assert.deepEqual(fileStepLinesOf(withRecord), ['The instructions ask for a PDF: save the Word file as PDF before you upload it.'])
  assert.equal(leftForYou(withRecord), 'Read the file, then upload it on the page. The instructions ask for a PDF: save the Word file as PDF before you upload it.')
  // No steps in the record or the deliverable: nothing added
  assert.equal(leftForYou({ ...withRecord, result: { ...r, studentSteps: undefined }, deliverable: { ...deliverable, studentSteps: undefined } }), 'Read the file, then upload it on the page.')
}

/** The result block says the coverage once, in its own line, and never repeats the note under it. */
function coverageLineCases(): void {
  const facts = { ranAs: 'fill-and-review' as const, heldBack: false, filled: 0, total: 0, prepared: 0, submitted: false, sources: [], draft: '' }
  const deliverable = { kind: 'presentation' as const, folderPath: '/x', files: DECK_FILES, humanSteps: [] }
  const note = `${deliverableReadyNote(deliverable, { todoChecklist: false })} Covers 17/17 requirements.`
  const it = item({ id: 'deck', workLane: 'copilot-prep', status: 'ready-review', deliverable, note })
  const all = { ...it, result: buildTaskResult(it, { ...facts, coverage: { covered: 17, total: 17, missing: [] } }, 1) }
  assert.deepEqual(all.result?.coverage, { covered: 17, total: 17, missing: [] })
  assert.equal(coverageLineOf(all), 'Covers 17 of 17 things the instructions ask for.')
  assert.equal(resultNoteOf(all), null, 'a task with a record does not repeat its note in the block')
  assert.deepEqual(resultCheckLinesOf(all), ['Covers 17 of 17 things the instructions ask for.'])
  const gaps = buildTaskResult(it, { ...facts, coverage: { covered: 12, total: 17, missing: ['Cite two readings', 'Include a  timeline', 'Name the audience', 'A fourth', 'A fifth'] } }, 1)
  assert.equal(
    coverageLineOf({ ...it, result: gaps }),
    'Covers 12 of 17 things the instructions ask for. Missing: Cite two readings; Include a timeline; Name the audience (+2 more).'
  )
  // No record: the note stays (rows from before the record, and the status bar); a stopped task keeps its why
  assert.equal(resultNoteOf(it), note)
  assert.equal(resultNoteOf({ ...all, status: 'flagged', note: 'The board did not load.' }), 'The board did not load.')
  assert.deepEqual(resultCheckLinesOf({ ...all, status: 'flagged', note: 'The board did not load.' }), [], 'the note says it there: no second coverage line')
  // No requirement list: no coverage line, nothing in the record
  assert.equal(buildTaskResult(it, { ...facts, coverage: null }, 1).coverage, undefined)
  assert.equal(boundCoverage({ covered: 0, total: 0, missing: [] }), null)
  // Bounded: at most 12 missing items, each cut
  const many = boundCoverage({ covered: 0, total: 40, missing: Array.from({ length: 40 }, (_, i) => `${'x'.repeat(400)} ${i}`) })
  assert.equal(many?.missing.length, 12)
  assert.ok(many!.missing.every((m) => m.length <= 240))
  // A written post's other findings ride with the record and show in place of the note
  const post = item({ id: 'post', status: 'ready-review', note: 'Wrote your post. Covers 3/4 of the prompt’s requirements. Generic — add a specific reading or lecture before posting.' })
  const postResult = buildTaskResult(
    post,
    { ...facts, filled: 1, total: 1, draft: 'Body', coverage: { covered: 3, total: 4, missing: ['Reply to a classmate'] }, checkNotes: ['Generic — add a specific reading or lecture before posting.'] },
    1
  )
  assert.deepEqual(resultCheckLinesOf({ ...post, result: postResult }), [
    'Covers 3 of 4 things the instructions ask for. Missing: Reply to a classmate.',
    'Generic — add a specific reading or lecture before posting.'
  ])
}

function chipCases(): void {
  const project = item({ id: 'p', title: 'Final Project', itemType: 'Final Project', workLane: 'copilot-prep', importance: 'critical', importanceReason: 'Final Project · due in 3 days' })
  const kind = typeChipOf(project)
  assert.equal(kind, 'File to hand in', 'a type equal to the title gives way to the kind of work')
  assert.deepEqual(importanceChipOf(project, kind), { label: 'Major', tone: 'danger' }, 'importance never repeats the title')
  const discussion = item({ id: 'd', title: 'Week 16: What Was Your Biggest Takeaway', itemType: 'Week 16', courseDataId: 'discussion:42' })
  assert.equal(typeChipOf(discussion), 'Discussion post', 'a type contained in the title gives way too')
  assert.equal(workKindOf(item({ id: 'q', courseDataId: 'quiz:7' })), 'quiz')
  assert.equal(workKindOf(item({ id: 'pp', workLane: 'copilot-prep', deliverable: { kind: 'paper', folderPath: '/x', files: [], humanSteps: [] } })), 'paper')
  assert.equal(typeChipOf(item({ id: 'h', title: 'Homework 4', itemType: 'Quiz' })), 'Quiz', 'a type that adds something stays')
  assert.equal(typeChipOf(item({ id: 'n', title: 'Quiz', itemType: 'Quiz' })), null, 'nothing to add: no chip')
  // The course data's hand-in says more than the portal's own word for the item
  assert.equal(typeChipOf(item({ id: 'w', title: 'Week 1 Response', itemType: 'Assignment', handIn: ['text'] })), 'Written answer')
  assert.equal(typeChipOf(item({ id: 'x', title: 'Week 1 Response', itemType: 'Assignment' })), 'Assignment', 'no hand-in stated: the item\'s own type')
  assert.equal(typeChipOf(item({ id: 'y', title: 'Week 2 Quiz: Ships', itemType: 'Quiz', handIn: ['quiz'] })), null, 'the kind repeats the title and so does the type')
  assert.equal(typeChipOf(item({ id: 'z', title: 'Week 1 Discussion', itemType: 'Assignment', handIn: ['post'] })), 'Discussion post')
  const high = item({ id: 'i', title: 'Essay 2', itemType: 'Assignment', importance: 'high', importanceReason: 'Worth 30%' })
  assert.deepEqual(importanceChipOf(high, typeChipOf(high)), { label: 'Worth 30%', tone: 'warn' })
  assert.equal(importanceChipOf(item({ id: 's' }), null), null)
}

function noteCases(): void {
  const paper = { kind: 'paper' as const, files: [{ label: 'Paper Draft (.docx)', path: '/x/a.docx', kind: 'docx' as const }] }
  assert.equal(deliverableIsPresented(paper), false)
  assert.ok(!/record/i.test(deliverableReadyNote(paper, { todoChecklist: false })), deliverableReadyNote(paper, { todoChecklist: false }))
  const deck = { kind: 'presentation' as const, files: DECK_FILES }
  assert.ok(/give or record the presentation/.test(deliverableReadyNote(deck, { todoChecklist: false })))
  assert.ok(/record the video/.test(deliverableReadyNote({ kind: 'video-script', files: [] }, { todoChecklist: true })))
  // "Left for you" for a paper names no talk
  const p = item({ id: 'pa', workLane: 'copilot-prep', status: 'ready-review', deliverable: { ...paper, folderPath: '/x', humanSteps: [] } })
  assert.equal(leftForYou(p), 'Read the file, then upload it on the page.')
}

export const suite: TestSuite = {
  name: 'Review First run fixes (scorecard type, result record, folders, Start, chips, deliverables root)',
  run: async () => {
    scorecardCases()
    taskEventCases()
    resultRecordCases()
    folderCases()
    rootCases()
    startCases()
    toDoCountCases()
    fileStepCases()
    coverageLineCases()
    chipCases()
    noteCases()
  }
}
