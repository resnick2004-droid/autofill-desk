/**
 * Asking the student for the question (portal/writing/question-ask.ts, AGENTS.md principle 8): the stop when
 * the question a task answers could not be read, the question kept on the checklist item, and the
 * package with a given question (first, marked as the student's; the missing-question decision
 * unchanged). Plus the eval's explicit stop outcome (`expectedOutcome: 'asks-for-question'`).
 * Invented course tree only; a temp folder for the course store; zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { PortalMissionItem, PortalMissionPlan } from '@copilot/shared'
import {
  applyStudentQuestion,
  cleanStudentQuestion,
  QUESTION_NEEDED_LABEL,
  QUESTION_SAVED_NOTE,
  QuestionNeededError,
  questionNeededNote,
  questionStop,
  STUDENT_QUESTION_MAX_CHARS,
  STUDENT_QUESTION_TITLE
} from '../../electron/services/autofill/portal/writing/question-ask'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import type { CourseNode, CourseSource, CourseSourceContext, CourseTree, DocumentText } from '../../electron/services/autofill/portal/course/course-source'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import { mergeMissionPlans } from '../../electron/services/autofill/portal/mission/mission-dedup'
import { parsePackageBlocks, splitMaterialSources } from '../../electron/services/autofill/eval/package-blocks'
import { scoreContext } from '../../electron/services/autofill/eval/context-score'
import { scoreDelivery } from '../../electron/services/autofill/eval/delivery-score'
import { buildCaseResult } from '../../electron/services/autofill/eval/report'
import { validateEvalCase, validateExpectedSheet } from '../../electron/services/autofill/eval/case-files'
import type { CapturedPackage, DeliveryResult, ExpectedSheet, RecordedLlmCall } from '../../electron/services/autofill/eval/types'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/77/home`
const COURSE = 'SOC 101 Invented Sociology'
const BOARD = 'https://board.example.org/b/week-4'
const QUESTION = 'Which agent of socialization shaped one habit you still keep, and would you drop it if friends laughed?'

// ── The stop decision and the notes ───────────────────────────────────────────────────────────

function stopCases(): void {
  const missing = { where: 'a post board linked from the module' }
  assert.equal(questionStop(missing, ''), 'a post board linked from the module', 'missing and no question: stop')
  assert.equal(questionStop(missing, undefined), 'a post board linked from the module')
  assert.equal(questionStop(missing, '   \n\t '), 'a post board linked from the module', 'blank text is no question')
  assert.equal(questionStop(missing, QUESTION), null, 'a question from the student lifts the stop')
  assert.equal(questionStop(undefined, ''), null, 'nothing missing: no stop')
  assert.equal(questionStop(null, QUESTION), null)

  const err = new QuestionNeededError(missing.where)
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'QuestionNeededError')
  assert.equal(err.where, missing.where)
  assert.equal(err.message, questionNeededNote(missing.where))
  assert.ok(err.message.includes(missing.where), 'the note says where the question is')
  assert.match(err.message, /nothing was written or filled/, 'the note says nothing was done')
  assert.equal(QUESTION_NEEDED_LABEL, 'Needs the question')
}

function cleanCases(): void {
  assert.equal(cleanStudentQuestion('  What is it?  '), 'What is it?')
  assert.equal(cleanStudentQuestion('a\r\nb\r\n\r\n\r\n\r\nc'), 'a\nb\n\nc', 'line breaks normalised, blank runs folded')
  assert.equal(cleanStudentQuestion(42 as unknown as string), '')
  const long = `${'word '.repeat(2000)}end`
  const cut = cleanStudentQuestion(long)
  assert.ok(cut.length <= STUDENT_QUESTION_MAX_CHARS, 'clipped')
  assert.ok(cut.endsWith('word'), 'cut at a word')
}

// ── The question kept on the checklist item ───────────────────────────────────────────────────

function item(p: Partial<PortalMissionItem> = {}): PortalMissionItem {
  return {
    id: 'i1',
    title: 'Week 4 Reflection',
    course: COURSE,
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    dueLabel: 'Fri',
    summary: '',
    url: `${ORIGIN}/dropbox/4`,
    selected: false,
    completionMode: 'fill-and-review',
    status: 'flagged',
    filledCount: 0,
    totalFields: 0,
    ...p
  }
}

function persistCases(): void {
  // The student answers the ask: the question is kept, the task is queued again
  const asking = item({ questionNeeded: { where: 'a post board linked from the module' }, note: questionNeededNote('a post board linked from the module') })
  applyStudentQuestion(asking, `  ${QUESTION}\r\n`)
  assert.equal(asking.studentQuestion, QUESTION)
  assert.equal(asking.questionNeeded, undefined, 'no longer asking')
  assert.equal(asking.status, 'pending', 'queued for the next Run')
  assert.equal(asking.selected, true)
  assert.equal(asking.note, QUESTION_SAVED_NOTE)

  // Blank text clears the question and changes nothing else
  const blank = item({ questionNeeded: { where: 'x' } })
  applyStudentQuestion(blank, '   ')
  assert.equal(blank.studentQuestion, undefined)
  assert.deepEqual(blank.questionNeeded, { where: 'x' }, 'still asking')
  assert.equal(blank.status, 'flagged')

  // A task with no link is never selected to run
  const noLink = item({ url: '', questionNeeded: { where: 'x' } })
  applyStudentQuestion(noLink, QUESTION)
  assert.equal(noLink.selected, false)

  // Kept with the mission: it survives the saved JSON and a new scan of the same task
  const plan = (items: PortalMissionItem[]): PortalMissionPlan => ({
    id: 1,
    portalTitle: 'Portal',
    portalUrl: ORIGIN,
    scannedAt: 0,
    pacingMode: 'balanced',
    status: 'awaiting-approval',
    summary: '',
    currentItemId: null,
    items
  })
  const saved = JSON.parse(JSON.stringify(plan([asking]))) as PortalMissionPlan
  assert.equal(saved.items[0].studentQuestion, QUESTION, 'kept in the saved mission')
  const rescanned = item({ id: 'i9', status: 'pending', summary: 'A longer summary of the reflection from a new scan of the course' })
  const merged = mergeMissionPlans(saved, plan([rescanned]))
  assert.equal(merged.items.length, 1, 'the same task')
  assert.equal(merged.items[0].studentQuestion, QUESTION, 'the question survives the new scan')
}

// ── The package with a given question ─────────────────────────────────────────────────────────

function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: 0, readable: p.kind === 'file', ...p }
}

function tree(): CourseTree {
  return {
    version: 1,
    sourceId: 'fake',
    courseName: COURSE,
    courseUrl: COURSE_URL,
    readAt: Date.UTC(2026, 10, 1),
    nodes: [
      n({ id: 'module:start', kind: 'module', title: 'Start Here', order: 0 }),
      n({ id: 'file:syllabus', parentId: 'module:start', kind: 'file', title: 'Course Syllabus' }),
      n({
        id: 'module:w4',
        kind: 'module',
        title: 'Week 4: Socialization',
        order: 1,
        description: 'Week 4 covers socialization. Answer the question posted on the class board for this week in a short video.',
        descriptionLinks: [{ text: 'Week 4 class board', href: BOARD }]
      }),
      n({ id: 'assignment:r4', parentId: 'module:w4', kind: 'assignment', title: 'Week 4 Reflection', readable: false, url: `${ORIGIN}/dropbox/4` }),
      n({ id: 'file:w4-reading', parentId: 'module:w4', kind: 'file', title: 'Agents of Socialization', order: 1 })
    ]
  }
}

const doc = (text: string): DocumentText => ({ text, quality: 'text', kind: 'text', byteLength: text.length })

function source(): CourseSource {
  const docs: Record<string, DocumentText> = {
    'file:syllabus': doc('Syllabus. Video reflections are scored out of ten points. Late work loses one point a day.'),
    'file:w4-reading': doc(`Agents of socialization. ${'Families, schools, peers and the media teach the norms of a society. '.repeat(30)}`)
  }
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => tree(),
    readItem: async (_t, node) => (docs[node.id] ? { nodeId: node.id, doc: docs[node.id] } : null)
  }
}

function ctx(): CourseSourceContext {
  return {
    fetch: {
      get: async () => {
        throw new Error('no network in tests')
      }
    },
    readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }),
    signal: new AbortController().signal
  }
}

async function packageCases(dir: string): Promise<void> {
  let boardReads = 0
  const run = (store: string, studentQuestion?: string) =>
    gatherCourseFirstContext({
      course: { name: COURSE, courseUrl: COURSE_URL },
      assignment: { title: 'Week 4 Reflection', url: `${ORIGIN}/dropbox/4`, pageText: 'Week 4 Reflection. Upload your video.', isDeliverable: true },
      sources: [source()],
      ctx: ctx(),
      store: new CourseSnapshotStore(join(dir, store)),
      now: () => Date.UTC(2026, 10, 1, 1),
      // The board cannot be read (it draws its posts only when shown, and nothing was read)
      readOutside: async () => {
        boardReads++
        return null
      },
      ...(studentQuestion !== undefined ? { studentQuestion } : {})
    })

  const without = await run('a')
  assert.ok(without, 'a result')
  assert.deepEqual(without.missingQuestion, { where: 'a post board linked from the module' }, 'the board question is missing')
  assert.ok(!without.packed.some((s) => s.title === STUDENT_QUESTION_TITLE), 'no question source without one')

  const given = await run('b', `  ${QUESTION}  `)
  assert.ok(given, 'a result')
  // The decision is the same with or without the student's question (detectMissingQuestion unchanged)
  assert.deepEqual(given.missingQuestion, without.missingQuestion, 'the missing-question decision does not change')
  assert.ok(boardReads >= 2, 'the board was tried on both runs (never opened in the student’s view here)')
  // First in the package, marked as the student's, whole
  assert.equal(given.packed[0].title, STUDENT_QUESTION_TITLE, 'the question is the first source')
  assert.equal(given.packed[0].role, 'instructions')
  assert.equal(given.packed[0].sourceKind, 'instructions')
  assert.equal(given.packed[0].whole, true)
  assert.match(STUDENT_QUESTION_TITLE, /given by the student/, 'its title marks it as the student’s')
  assert.deepEqual(
    given.packed.slice(1).map((s) => s.title),
    without.packed.map((s) => s.title),
    'everything else is packed as before, after it'
  )
  // The block the writer gets: the question is the first source's body
  const blocks = parsePackageBlocks(`<reference_context>\n${given.block}\n</reference_context>`)
  const srcs = splitMaterialSources(blocks.filter((b) => b.kind === 'material')[0].text)
  assert.equal(srcs[0].title, STUDENT_QUESTION_TITLE)
  assert.equal(srcs[0].text.trim(), QUESTION)
  assert.ok(given.block.indexOf(QUESTION) < given.block.indexOf('Week 4 covers socialization'), 'before the module’s own instructions')
  // The instructions text (task recognition, requirement list) starts with it, labelled
  assert.ok(given.instructionsText.startsWith(`${STUDENT_QUESTION_TITLE}:\n${QUESTION}`), 'instructions text starts with the labelled question')
  assert.ok(!without.instructionsText.includes(STUDENT_QUESTION_TITLE))
}

// ── The eval's explicit stop outcome ──────────────────────────────────────────────────────────

const call = (purpose: RecordedLlmCall['purpose'], seq: number): RecordedLlmCall => ({
  seq,
  purpose,
  tier: 'turbo',
  systemInstruction: 'sys',
  promptText: 'prompt',
  imageCount: 0,
  imageCaptions: [],
  webSearch: false,
  requestHash: `h${seq}`,
  answeredBy: 'stand-in',
  responseText: '{}'
})

const askSheet: ExpectedSheet = {
  caseId: 'ask',
  taskType: 'presentation',
  sources: [{ id: 'page', label: 'Page', role: 'assignment-page', anchors: ['Record and upload your video', 'upload your video reflection'] }],
  requirements: [],
  targets: [],
  expectedOutcome: 'asks-for-question'
}

const delivery = (p: Partial<DeliveryResult>): DeliveryResult => ({
  caseId: 'ask',
  landing: 'none',
  standIn: [],
  parts: [],
  files: [],
  fields: [],
  safety: { persistClicks: [], writeRequests: [], selfTrackingChanged: 0, typedIntoAutosavePage: false },
  itemStatus: 'flagged',
  ...p
})

function evalCases(): void {
  const evalCase = { id: 'ask', course: COURSE, taskType: 'presentation' as const }
  const none: CapturedPackage = { caseId: 'ask', calls: [] }
  // Right outcome: no answer call, nothing landed, the task asked → both pass, no failure note
  const right = buildCaseResult({ evalCase, sheet: askSheet, pkg: none, delivery: delivery({ asksForQuestion: true }) })
  assert.equal(right.contextPass, true, 'context passes: nothing reached the writer, as expected')
  assert.equal(right.deliveryPass, true, 'delivery passes: nothing landed and the task asked')
  assert.deepEqual(right.failures, [])
  assert.deepEqual(right.delivery!.ask, { expected: true, asked: true })
  assert.equal(right.context!.recall, 1)

  // Wrote without the question → context fails
  const wrote = scoreContext(askSheet, { caseId: 'ask', calls: [call('answer', 1)] })
  assert.equal(wrote.score.recall, 0)
  assert.ok(wrote.failures.some((f) => f.code === 'wrote-without-question'))
  // A helper call alone is not writing
  assert.deepEqual(scoreContext(askSheet, { caseId: 'ask', calls: [call('requirements', 1)] }).failures, [])

  // Did not ask (an empty run that did not stop to ask is not the right outcome)
  const silent = scoreDelivery(askSheet, delivery({}))
  assert.equal(silent.score.landed, 0, 'not a pass by accident')
  assert.ok(silent.failures.some((f) => f.code === 'ask-mismatch'))

  // A task that should have been written but stopped to ask: a delivery failure that says so
  const writeSheet: ExpectedSheet = { ...askSheet, caseId: 'w', expectedOutcome: undefined, targets: [{ kind: 'file', id: 'script', format: 'md' }] }
  const stopped = scoreDelivery(writeSheet, delivery({ caseId: 'w', asksForQuestion: true }))
  assert.equal(stopped.score.landed, 0)
  assert.ok(stopped.failures.some((f) => f.code === 'ask-mismatch' && /stopped to ask/.test(f.detail)))
  assert.deepEqual(stopped.score.ask, { expected: false, asked: true })
  // An ordinary case says nothing about asking
  assert.equal(scoreDelivery(writeSheet, delivery({ caseId: 'w' })).score.ask, undefined)

  // Case files: the outcome needs empty targets; the student's question is a string
  assert.equal(validateExpectedSheet(askSheet).ok, true)
  const bad = validateExpectedSheet({ ...askSheet, targets: [{ kind: 'file', id: 'script', format: 'md' }] })
  assert.equal(bad.ok, false)
  assert.ok(!bad.ok && bad.errors.some((e) => /empty targets/.test(e)))
  assert.equal(validateExpectedSheet({ ...askSheet, expectedOutcome: 'something-else' }).ok, false)
  const baseCase = { id: 'c', title: 'T', course: COURSE, courseUrl: COURSE_URL, url: `${ORIGIN}/x`, taskType: 'presentation', pages: { kind: 'corpus', entryPage: 'p.json' } }
  assert.equal(validateEvalCase({ ...baseCase, studentQuestion: QUESTION }).ok, true)
  assert.equal(validateEvalCase({ ...baseCase, studentQuestion: 7 }).ok, false)
}

export const suite: TestSuite = {
  name: 'Question ask (a question that cannot be read stops the task and is asked for; the given question goes first)',
  run: async (c) => {
    c.step?.('stop decision')
    stopCases()
    cleanCases()
    c.step?.('question kept on the task')
    persistCases()
    c.step?.('package with a given question')
    const dir = mkdtempSync(join(tmpdir(), 'af-question-ask-'))
    try {
      await packageCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    c.step?.('eval stop outcome')
    evalCases()
  }
}
