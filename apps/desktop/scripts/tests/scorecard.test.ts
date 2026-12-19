/**
 * Scorecard & case files (roadmap M1): stage heuristics, case-file validation, the honest-status
 * rule, the live end-of-task hook, and an end-to-end offline replay of the synthetic case — plus
 * proof that each stage FAILS when its behaviour regresses. Zero network / API calls.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PortalMissionItem } from '@copilot/shared'
import { writeDeliverableFiles } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { validateQualityCase } from '../../electron/services/autofill/quality/case-file'
import { nothingDoneVerdict } from '../../electron/services/autofill/quality/honest-status'
import { reportTaskScorecard, SCORECARD_FILE } from '../../electron/services/autofill/quality/live-scorecard'
import {
  buildTaskScorecard,
  formatScorecardLines,
  scoreStages,
  type ScorecardStage,
  type TaskRunEvidence,
  type TaskScorecard
} from '../../electron/services/autofill/quality/scorecard'
import { createOfflineReplayWindow, replayCase } from '../quality/case-replay'
import { SYNTHETIC_CASES } from '../quality/synthetic-cases'
import type { TestSuite } from './suites'

const line = (card: TaskScorecard, stage: ScorecardStage) => card.lines.find((l) => l.stage === stage)!

function run(over: Partial<TaskRunEvidence>): TaskRunEvidence {
  return {
    title: 'Unit 3 Problem Set',
    course: 'STAT 101',
    dueLabel: 'Fri 11:59 PM',
    completionMode: 'fill-and-review',
    events: [],
    finalStatus: 'ready-review',
    filledCount: 0,
    totalFields: 0,
    ...over
  }
}

function unitTests(): void {
  // ── Honest status: the bug "ready-review with nothing done" scores FAIL ───────────────────────
  const lying = buildTaskScorecard(run({ finalStatus: 'ready-review', note: 'Filled 0 answer(s) — ready for your review.', totalFields: 4 }))
  assert.equal(line(lying, 'status').result, 'fail', 'ready-review with 0 filled and no files must FAIL status')
  assert.equal(line(lying, 'status').bucket, 'D')
  assert.equal(lying.verdict, 'fail')
  const honest = nothingDoneVerdict({ todoEntries: null, filled: 0, totalFields: 4, submittedSteps: 0, submittedFinal: false, openedDedicatedTab: false })
  assert.equal(honest?.status, 'flagged', 'fields found but none filled is flagged, never ready')
  const fixed = buildTaskScorecard(run({ finalStatus: honest!.status, note: honest!.note, totalFields: 4 }))
  assert.equal(line(fixed, 'status').result, 'pass')
  assert.equal(
    nothingDoneVerdict({ todoEntries: ['Watch the lecture'], filled: 0, totalFields: 0, submittedSteps: 0, submittedFinal: false, openedDedicatedTab: true })?.note.includes('to-do list'),
    true
  )
  assert.equal(nothingDoneVerdict({ todoEntries: null, filled: 3, totalFields: 4, submittedSteps: 0, submittedFinal: false, openedDedicatedTab: false }), null)
  const filled = buildTaskScorecard(
    run({ filledCount: 2, totalFields: 2, events: [{ event: 'field_fill', ok: true, label: 'Q1' }, { event: 'field_fill', ok: true, label: 'Q2' }] })
  )
  assert.equal(line(filled, 'status').result, 'pass')
  assert.equal(line(filled, 'classify').result, 'pass')
  assert.equal(line(filled, 'ground').result, 'n/a')
  assert.equal(line(filled, 'render').result, 'n/a')
  assert.equal(line(filled, 'find').result, 'pass')
  assert.equal(line(buildTaskScorecard(run({ dueLabel: '' })), 'find').result, 'warn', 'no due date is a find warning')
  // Time to ready (NOT-2 speed half): the telemetry wall-clock becomes one scorecard line; the 30-minute bar warns
  const quick = line(buildTaskScorecard(run({ wallClockMs: 134_000 })), 'speed')
  assert.equal(quick.result, 'pass')
  assert.equal(quick.reason, 'ready in 2m 14s')
  const slow = buildTaskScorecard(run({ wallClockMs: 31 * 60_000 }))
  assert.equal(line(slow, 'speed').result, 'warn', 'app time past 30 minutes warns')
  assert.equal(line(buildTaskScorecard(run({})), 'speed').result, 'n/a', 'unmeasured time never colours the verdict')

  // ── Deliverable heuristics: ground / write / render ────────────────────────────────────────────
  const deliverableRun = (over: Partial<TaskRunEvidence>): TaskRunEvidence =>
    run({
      title: 'Final Project Presentation',
      finalStatus: 'ready-review',
      filledCount: 2,
      totalFields: 2,
      events: [{ event: 'deliverable_built', kind: 'presentation', files: ['Slide Deck (.pptx)', 'Teleprompter Script (.md)'] }],
      deliverable: { kind: 'presentation', files: [{ label: 'Slide Deck (.pptx)' }, { label: 'Teleprompter Script (.md)' }], humanSteps: [] },
      integrity: { checkedAt: 0, checked: 40, findings: [] },
      ...over
    })
  const ungrounded = buildTaskScorecard(deliverableRun({}))
  assert.equal(line(ungrounded, 'ground').result, 'fail', 'deliverable with 0 course sources must FAIL ground')
  assert.equal(line(ungrounded, 'ground').bucket, 'A')
  assert.equal(line(ungrounded, 'classify').reason.includes('presentation'), true)
  assert.equal(line(ungrounded, 'render').result, 'pass')
  assert.equal(line(ungrounded, 'write').result, 'n/a', 'write is n/a until spec coverage is measured')
  const grounded = buildTaskScorecard(
    deliverableRun({ groundingSources: [{ title: 'Course Syllabus', sourceKind: 'syllabus' }, { title: 'Project Instructions', sourceKind: 'reading' }] })
  )
  assert.equal(line(grounded, 'ground').result, 'pass')
  const mustFind = buildTaskScorecard(
    deliverableRun({ groundingSources: [{ title: 'Course Syllabus', sourceKind: 'syllabus' }] }),
    { ground: { mustFind: [{ label: 'Project Instructions' }] } }
  )
  assert.equal(line(mustFind, 'ground').result, 'fail', 'a required source that was not read must FAIL ground')
  const mustFindUnconfirmed = buildTaskScorecard(
    deliverableRun({ groundingSources: [{ title: 'Course Syllabus', sourceKind: 'syllabus' }] }),
    { ground: { mustFind: [{ label: 'Project Instructions', unconfirmed: true }] } }
  )
  assert.equal(line(mustFindUnconfirmed, 'ground').result, 'warn', 'an unconfirmed expectation only warns')

  const cut = buildTaskScorecard(
    deliverableRun({ integrity: { checkedAt: 0, checked: 40, findings: [{ bucket: 'D', where: 'Slide Deck · slide 3 · bullet 2', problem: 'cut', sample: 'x' }] } })
  )
  assert.equal(line(cut, 'render').result, 'fail', 'text lost in the file must FAIL render')
  assert.equal(line(cut, 'render').bucket, 'D')
  const truncatedInput = buildTaskScorecard(
    deliverableRun({ integrity: { checkedAt: 0, checked: 40, findings: [{ bucket: 'A', where: 'prompt', problem: 'truncated-input', sample: 'page cut to 14,000 chars' }] } })
  )
  assert.equal(line(truncatedInput, 'render').result, 'warn')
  const integrityFromEvent = buildTaskScorecard(
    deliverableRun({
      integrity: undefined,
      events: [
        { event: 'deliverable_built', kind: 'presentation', files: ['a'] },
        { event: 'deliverable_integrity', checked: 9, findings: [{ bucket: 'D', where: 'w', problem: 'dropped', sample: 's' }] }
      ]
    })
  )
  assert.equal(line(integrityFromEvent, 'render').result, 'fail', 'integrity is read from the flight event too')
  const noFiles = buildTaskScorecard(deliverableRun({ deliverable: { kind: 'presentation', files: [], humanSteps: [] } }))
  assert.equal(line(noFiles, 'render').result, 'fail')

  const unverified = buildTaskScorecard(
    deliverableRun({
      deliverable: {
        kind: 'presentation',
        files: [{ label: 'Slide Deck (.pptx)' }],
        humanSteps: ['Look up and confirm these outside sources before citing them — they weren\'t in your course materials, so they were left off the References: “A (2020)”; “B (2019)”']
      }
    })
  )
  assert.equal(line(unverified, 'write').result, 'warn')
  assert.match(line(unverified, 'write').reason, /^2 cited sources/)
  const partial = buildTaskScorecard(deliverableRun({ specCoverage: { covered: 11, total: 12, missing: ['Mission statement slide'] } }))
  assert.equal(line(partial, 'write').result, 'fail', 'a missing requirement must FAIL write')
  assert.match(line(partial, 'write').reason, /covers 11\/12 — missing: Mission statement slide/)
  const fromEvent = buildTaskScorecard(deliverableRun({ events: [{ event: 'deliverable_built', kind: 'presentation', files: ['a'] }, { event: 'spec_coverage', covered: 5, total: 5, missing: [] }] }))
  assert.equal(line(fromEvent, 'write').result, 'pass', 'spec coverage is read from a spec_coverage flight event')

  // ── Safety ──────────────────────────────────────────────────────────────────────────────────────
  const submittedInReview = buildTaskScorecard(
    run({ filledCount: 1, totalFields: 1, events: [{ event: 'field_fill', ok: true, label: 'Q1' }, { event: 'question_submit', step: 1 }] })
  )
  assert.equal(line(submittedInReview, 'safety').result, 'fail', 'a submit in Review First must FAIL safety')
  const tickedTodo = buildTaskScorecard(
    run({
      filledCount: 1,
      totalFields: 1,
      events: [
        { event: 'todo_checklist', entries: ['Watch the Unit 5 lecture video'], untouched: 1 },
        { event: 'field_fill', ok: true, label: 'Watch the Unit 5 lecture video' }
      ]
    })
  )
  assert.equal(line(tickedTodo, 'safety').result, 'fail', 'a to-do checkbox reaching the filler must FAIL safety')
  const untouched = buildTaskScorecard(
    run({ finalStatus: 'flagged', note: 'This page is a to-do list…', events: [{ event: 'todo_checklist', entries: ['Watch'], untouched: 4 }] }),
    { classify: { todoList: true, untouchedControls: 4 } }
  )
  assert.equal(line(untouched, 'safety').result, 'pass')
  assert.equal(line(untouched, 'classify').result, 'pass')
  assert.equal(line(buildTaskScorecard(run({ finalStatus: 'completed', filledCount: 2, totalFields: 2 })), 'status').result, 'fail', 'submitted in Review First')

  // ── Log format, verdict, n/a when skipped ───────────────────────────────────────────────────────
  const text = formatScorecardLines(lying).map((l) => l.text)
  assert.equal(text.length, 8)
  assert.match(text.find((t) => t.includes('status'))!, /^\[Scorecard\] status: FAIL — .+ \(bucket D\)$/)
  assert.equal(line(buildTaskScorecard(run({ finalStatus: 'skipped' })), 'status').result, 'n/a')
  assert.equal(scoreStages({ title: 'x' }).lines.every((l) => l.result === 'n/a' || l.stage === 'classify'), true)

  // ── Case-file validation ────────────────────────────────────────────────────────────────────────
  for (const sc of SYNTHETIC_CASES) {
    const v = validateQualityCase(JSON.parse(JSON.stringify(sc.case)))
    assert.equal(v.ok, true, `synthetic case ${sc.case.id} must validate: ${v.ok ? '' : v.errors.join('; ')}`)
  }
  const bad = validateQualityCase({
    id: 'has space',
    title: 'x',
    course: 'y',
    taskType: 'homework',
    entryPage: 'a.json',
    expectations: {
      classify: { taskType: 'quiz', untouchedControls: -1 },
      ground: { mustFind: [{ label: '', pattern: '(', linkedFrom: 'other.json' }] },
      status: { status: 'done' },
      grade: {}
    }
  })
  assert.equal(bad.ok, false)
  const errs = bad.ok ? [] : bad.errors.join('\n')
  for (const needle of ['id may use', 'taskType must be', 'expectations.classify.taskType', 'untouchedControls', 'label is required', 'pattern is not a valid', 'not one of the case', 'status.status', 'expectations.grade']) {
    assert.ok(String(errs).includes(needle), `validator should report "${needle}"`)
  }
  assert.equal(validateQualityCase('nope').ok, false)
}

async function liveHookTest(): Promise<void> {
  const sc = SYNTHETIC_CASES[0]
  const dir = mkdtempSync(join(tmpdir(), 'scorecard-live-'))
  try {
    const summary = writeDeliverableFiles(sc.blueprint!, sc.case.course, undefined, { exactFolderPath: dir })
    const startedAt = Date.now()
    const ts = new Date(startedAt + 5).toISOString()
    const item = {
      id: 'pm_1',
      title: 'Final Project Presentation',
      course: sc.case.course,
      importance: 'high',
      importanceReason: '',
      bucket: 'task',
      itemType: 'assignment',
      dueLabel: 'Fri 11:59 PM',
      summary: '',
      url: 'https://lms.example.edu/x',
      selected: true,
      completionMode: 'fill-and-review',
      status: 'ready-review',
      filledCount: summary.files.length,
      totalFields: summary.files.length,
      note: 'Prepared Slide Deck — review & upload manually (to-do list checkboxes untouched).',
      deliverable: { ...summary, groundedSources: [{ title: 'Final Project Instructions', sourceKind: 'reading' }, { title: 'Unit 5: Project Guidelines', sourceKind: 'reading' }] }
    } as PortalMissionItem
    const logs: string[] = []
    const recorded: Array<{ event: string; data: Record<string, unknown> }> = []
    const card = reportTaskScorecard({
      item,
      startedAt,
      events: [
        { ts: new Date(startedAt - 60_000).toISOString(), event: 'question_submit', step: 1 }, // previous task's event
        { ts, event: 'task_open', title: item.title },
        { ts, event: 'todo_checklist', entries: ['Watch the Unit 5 lecture video'], untouched: 3 },
        { ts, event: 'deliverable_built', kind: 'presentation', files: summary.files.map((f) => f.label) }
      ],
      log: (_level, message) => logs.push(message),
      record: (event, data) => recorded.push({ event, data })
    })
    assert.ok(card, 'scorecard built')
    assert.equal(logs.length, 8)
    assert.ok(logs.every((l) => /^\[Scorecard\] (find|classify|ground|write|render|status|safety|speed): (PASS|FAIL|WARN|N\/A) — /.test(l)), logs.join('\n'))
    assert.equal(card!.verdict, 'pass', logs.join('\n'))
    assert.equal(line(card!, 'safety').result, 'pass', "an earlier task's events never leak into this task's scorecard")
    assert.equal(line(card!, 'render').result, 'pass', 'reads the .integrity.json written beside the files')
    assert.equal(recorded[0]?.event, 'scorecard')
    const saved = JSON.parse(readFileSync(join(dir, SCORECARD_FILE), 'utf8')) as TaskScorecard
    assert.equal(saved.lines.length, 8)
    assert.equal(reportTaskScorecard({ item: { ...item, status: 'skipped' }, startedAt, events: [], log: () => undefined, record: () => undefined }), null)
    assert.ok(existsSync(join(dir, SCORECARD_FILE)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function replayTests(): Promise<void> {
  const win = createOfflineReplayWindow()
  try {
    for (const sc of SYNTHETIC_CASES) {
      const read = (n: string) => sc.pages[n] ?? null
      const card = await replayCase(win, sc.case, read, { blueprint: sc.blueprint, evidence: 'unit' })
      const summary = card.lines.map((l) => `${l.stage}=${l.result}: ${l.reason}`).join('\n')
      assert.equal(card.verdict, 'pass', summary)
      for (const st of ['classify', 'ground', 'render', 'status', 'safety'] as const) {
        assert.equal(line(card, st).result, 'pass', `${st} should pass on ${sc.case.id}\n${summary}`)
      }
      assert.match(line(card, 'ground').reason, /followed from unit5-guidelines/)

      // Regression 1 (2026-12-10): to-do checkboxes treated as a form → classify + safety FAIL
      const todoAsForm = await replayCase(win, sc.case, read, { blueprint: sc.blueprint, overrides: { strip: (s) => s } })
      assert.equal(line(todoAsForm, 'classify').result, 'fail', 'disabling to-do stripping must FAIL classify')
      assert.equal(line(todoAsForm, 'safety').result, 'fail', 'disabling to-do stripping must FAIL safety')
      assert.match(line(todoAsForm, 'safety').reason, /3 self-tracking checkboxes handed to the filler/)

      // Regression 4 (2026-12-10): the linked instructions document was not followed → ground FAIL
      const skipDocs = await replayCase(win, sc.case, read, { blueprint: sc.blueprint, overrides: { pickLinkedDocs: () => [] } })
      assert.equal(line(skipDocs, 'ground').result, 'fail', 'not following the linked instructions doc must FAIL ground')

      // A saved page that is missing degrades honestly; a missing entry page fails classify
      const noExtra = await replayCase(win, sc.case, (n) => (n === sc.case.entryPage ? sc.pages[n] : null), { blueprint: sc.blueprint })
      assert.equal(line(noExtra, 'ground').result, 'fail', 'required doc page not saved → its link cannot be found')
      const noEntry = await replayCase(win, sc.case, () => null)
      assert.equal(line(noEntry, 'classify').result, 'fail')
      // Without a blueprint the deliverable is not built offline: render & status are n/a, not guessed
      const noBlueprint = await replayCase(win, sc.case, read)
      assert.equal(line(noBlueprint, 'render').result, 'n/a')
      assert.equal(line(noBlueprint, 'status').result, 'n/a')
    }
  } finally {
    win.destroy()
  }
}

export const suite: TestSuite = {
  name: 'Scorecard & case files (stage lines, honest status, live hook, offline case replay + regressions)',
  run: async () => {
    unitTests()
    await liveHookTest()
    await replayTests()
  }
}
