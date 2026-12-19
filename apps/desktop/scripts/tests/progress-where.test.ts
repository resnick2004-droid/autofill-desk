/**
 * The harness reports where it is (polish plan C5, AGENTS.md principle 11): a course-first read of
 * an invented course whose first reading is a scan yields, in order, the course tree, document N
 * of M with its title, scanned page N of M (slow because the pages are pictures), then the other
 * documents — mapped to the `AutoFillProgressWhere` the status bar receives, with the task's place
 * in the run and the start times. The throttle keeps about four updates a second and never drops
 * the last update of a step. Also: reading several documents at once gives the same package as
 * reading one at a time. Temp folders only; zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AutoFillProgressWhere } from '@copilot/shared'
import {
  COURSE_READ_CONCURRENCY,
  type CourseNode,
  type CourseReadProgress,
  type CourseSource,
  type CourseTree
} from '../../electron/services/autofill/portal/course/course-source'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import { configureSavedRecognition, shutdownTextRecognition } from '../../electron/services/autofill/portal/documents/text-recognition'
import { courseReadSummary, ProgressPosition, ProgressThrottle, stepOfCourseRead } from '../../electron/services/autofill/progress-position'
import { describeWhere } from '../../src/autofill/progress-words'
import { buildLongScan } from './scan-fixture'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/404/home`
const COURSE = 'MARS 140 Lighthouses'

function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>, order: number): CourseNode {
  return { parentId: null, order, readable: p.kind === 'file', ...p }
}

function lighthouseCourse(): CourseTree {
  const nodes: CourseNode[] = [
    n({ id: 'module:start', kind: 'module', title: 'Start Here' }, 0),
    n({ id: 'file:syllabus', parentId: 'module:start', kind: 'file', title: 'Course Syllabus', fileName: 'syllabus.txt' }, 0),
    n({ id: 'module:w4', kind: 'module', title: 'Week 4: Keepers' }, 1),
    n({ id: 'assignment:w4', parentId: 'module:w4', kind: 'assignment', title: 'Week 4 Response', readable: false, url: `${ORIGIN}/dropbox/view?db=4&ou=404` }, 0),
    n({ id: 'file:w4-scan', parentId: 'module:w4', kind: 'file', title: 'The Lamplighters (scanned chapter)', fileName: 'lamplighters.pdf' }, 1),
    n({ id: 'file:w4-notes', parentId: 'module:w4', kind: 'file', title: 'Week 4 Lecture Notes', fileName: 'notes.txt' }, 2)
  ]
  return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: Date.now(), nodes }
}

const NOTES = `Week 4 lecture notes. ${'Keepers wrote the ledger every night, trimmed the wicks and polished the reflectors before dusk. '.repeat(20)}`
const SYLLABUS = `Syllabus. ${'Responses are 400 to 600 words and cite the week’s reading by page. '.repeat(10)}`

function lighthouseSource(scan: Buffer, reads: string[]): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => lighthouseCourse(),
    readItem: async (_t, node, ctx) => {
      reads.push(node.id)
      if (node.id === 'file:w4-scan') return { nodeId: node.id, doc: await ctx.readDocument(scan, 'lamplighters.pdf', { signal: ctx.signal }) }
      if (node.id === 'file:w4-notes') return { nodeId: node.id, doc: await ctx.readDocument(Buffer.from(NOTES), 'notes.txt', { signal: ctx.signal }) }
      if (node.id === 'file:syllabus') return { nodeId: node.id, doc: await ctx.readDocument(Buffer.from(SYLLABUS), 'syllabus.txt', { signal: ctx.signal }) }
      return null
    }
  }
}

const assignment = { title: 'Week 4 Response', url: `${ORIGIN}/dropbox/view?db=4&ou=404`, pageText: 'Write your response to this week’s reading.', isDeliverable: true }

async function readCourse(dir: string, scan: Buffer, onProgress?: (p: CourseReadProgress) => void, reads: string[] = []) {
  return gatherCourseFirstContext({
    course: { name: COURSE, courseUrl: COURSE_URL },
    assignment,
    sources: [lighthouseSource(scan, reads)],
    ctx: {
      fetch: {
        get: async () => {
          throw new Error('no network in tests')
        }
      },
      readDocument,
      signal: new AbortController().signal
    },
    store: new CourseSnapshotStore(dir),
    ...(onProgress ? { onProgress } : {})
  })
}

/** The where values a run's task gets from these events, as the controller maps them. */
function wheresOf(events: CourseReadProgress[], clock: () => number): AutoFillProgressWhere[] {
  const pos = new ProgressPosition(clock)
  pos.startTask({ course: COURSE, task: assignment.title, taskIndex: 2, taskTotal: 3 })
  const out: AutoFillProgressWhere[] = [pos.current()!]
  for (const e of events) {
    const { step, detail } = stepOfCourseRead(e)
    pos.step(step, detail)
    out.push(pos.current()!)
  }
  return out
}

async function sequenceCase(step: (name: string) => void): Promise<void> {
  step('a course-first read with one scanned reading reports, in order, where it is')
  const dir = mkdtempSync(join(tmpdir(), 'af-progress-'))
  try {
    configureSavedRecognition({ dir: null })
    const scan = buildLongScan(4, 'progress')
    const picks = selectForAssignment(lighthouseCourse(), assignment).picks.filter((x) => x.part !== 'description')
    assert.deepEqual(
      picks.map((x) => x.nodeId),
      ['file:w4-scan', 'file:w4-notes', 'file:syllabus'],
      'the scan is the first document the task reads'
    )
    const events: CourseReadProgress[] = []
    const result = await readCourse(join(dir, 'a'), scan, (e) => events.push(e))
    assert.ok(result && result.packed.some((s) => s.title.startsWith('The Lamplighters')), 'the recognised scan is in the package')

    const SCAN = 'The Lamplighters (scanned chapter)'
    const expected: CourseReadProgress[] = [
      { kind: 'tree' },
      { kind: 'document', title: SCAN, index: 1, total: 3 },
      { kind: 'pages', title: SCAN, index: 1, total: 3, page: 0, pageTotal: 4 },
      { kind: 'pages', title: SCAN, index: 1, total: 3, page: 1, pageTotal: 4 },
      { kind: 'pages', title: SCAN, index: 1, total: 3, page: 2, pageTotal: 4 },
      { kind: 'pages', title: SCAN, index: 1, total: 3, page: 3, pageTotal: 4 },
      { kind: 'pages', title: SCAN, index: 1, total: 3, page: 4, pageTotal: 4 },
      { kind: 'document', title: 'Week 4 Lecture Notes', index: 2, total: 3 },
      { kind: 'document', title: 'Course Syllabus', index: 3, total: 3 }
    ]
    assert.deepEqual(events, expected)

    // As the status bar receives it
    let t = 1_000
    const clock = (): number => (t += 10)
    const wheres = wheresOf(events, clock)
    assert.deepEqual(
      wheres.map((w) => [w.step, w.item ?? '', w.itemIndex ?? 0, w.itemTotal ?? 0, w.page ?? -1, w.pageTotal ?? 0, w.slowBecause ?? '']),
      [
        ['reading-assignment', '', 0, 0, -1, 0, ''],
        ['reading-course', '', 0, 0, -1, 0, ''],
        ['reading-course', SCAN, 1, 3, -1, 0, ''],
        ['reading-document', SCAN, 1, 3, 0, 4, 'scanned-pages'],
        ['reading-document', SCAN, 1, 3, 1, 4, 'scanned-pages'],
        ['reading-document', SCAN, 1, 3, 2, 4, 'scanned-pages'],
        ['reading-document', SCAN, 1, 3, 3, 4, 'scanned-pages'],
        ['reading-document', SCAN, 1, 3, 4, 4, 'scanned-pages'],
        ['reading-course', 'Week 4 Lecture Notes', 2, 3, -1, 0, ''],
        ['reading-course', 'Course Syllabus', 3, 3, -1, 0, '']
      ]
    )
    for (const w of wheres) {
      assert.equal(w.course, COURSE)
      assert.equal(w.task, assignment.title)
      assert.equal(w.taskIndex, 2)
      assert.equal(w.taskTotal, 3)
      assert.equal(w.taskStartedAt, wheres[0].taskStartedAt, 'the task start stays put')
    }
    // A step keeps its start time while it lasts; a new step starts its own
    assert.equal(wheres[2].stepStartedAt, wheres[1].stepStartedAt)
    assert.equal(wheres[7].stepStartedAt, wheres[3].stepStartedAt)
    assert.ok(wheres[3].stepStartedAt! > wheres[2].stepStartedAt!)
    assert.ok(wheres[8].stepStartedAt! > wheres[7].stepStartedAt!)

    // The one-line summary names the course, the document and the page in the student's words
    const line = courseReadSummary(events[3], COURSE, 'Task 2/3')
    assert.equal(line.title, `Task 2/3 · Reading ${COURSE}`)
    assert.match(line.detail, /“The Lamplighters \(scanned chapter\)” is a scan: page 1 of 4 read/)
    assert.match(courseReadSummary(events[2], COURSE, '').detail, /reading its 4 page pictures/)
    assert.match(courseReadSummary(events[7], COURSE, '').detail, /^Document 2 of 3: Week 4 Lecture Notes$/)

    // Second task on the course: everything is saved, no page is recognised again, no tree read
    const again: CourseReadProgress[] = []
    const reads: string[] = []
    const second = await readCourse(join(dir, 'a'), scan, (e) => again.push(e), reads)
    assert.equal(reads.length, 0, 'nothing fetched again')
    assert.equal(second?.block, result!.block)
    assert.deepEqual(again.map((e) => e.kind), ['document', 'document', 'document'], 'saved documents are listed, no scanned pages')

    // Reading several documents at once gives the package one-at-a-time reading gives
    assert.ok(COURSE_READ_CONCURRENCY > 1)
    const readsAll: string[] = []
    const fresh = await readCourse(join(dir, 'b'), scan, undefined, readsAll)
    assert.equal(fresh?.block, result!.block, 'the same package')
    assert.deepEqual([...readsAll].sort(), ['file:syllabus', 'file:w4-notes', 'file:w4-scan'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
    await shutdownTextRecognition()
  }
}

function throttleCase(step: (name: string) => void): void {
  step('the throttle: about four updates a second, the last update of each step always arrives')
  let now = 0
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  const th = new ProgressThrottle({
    intervalMs: 250,
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn, live: true }
      timers.push(t)
      return t as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: (t) => {
      ;(t as unknown as { live: boolean }).live = false
    }
  })
  const got: string[] = []
  const advance = (to: number): void => {
    for (;;) {
      const due = timers.filter((x) => x.live && x.at <= to).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      now = due.at
      due.live = false
      due.fn()
    }
    now = to
  }
  const push = (at: number, key: string, name: string, urgent = false): void => {
    advance(at)
    th.push(key, () => got.push(name), urgent)
  }
  push(0, 'A', 'a1') // first: at once
  push(50, 'A', 'a2') // waits
  push(100, 'A', 'a3') // replaces a2
  push(120, 'B', 'b1') // a3 is A's last: delivered now; b1 waits its turn
  advance(369)
  assert.deepEqual(got, ['a1', 'a3'])
  advance(370)
  assert.deepEqual(got, ['a1', 'a3', 'b1'])
  push(400, 'B', 'b2')
  push(450, 'B', 'b3')
  push(500, 'C', 'stopped', true) // the run ended: B's last, then the end, at once
  assert.deepEqual(got, ['a1', 'a3', 'b1', 'b3', 'stopped'])
  advance(5_000)
  assert.deepEqual(got, ['a1', 'a3', 'b1', 'b3', 'stopped'], 'nothing left over')

  // A burst of 200 updates of one step over two seconds: at most about four a second, the last one arrives
  got.length = 0
  for (let i = 0; i < 200; i++) push(10_000 + i * 10, 'D', `d${i}`)
  advance(20_000)
  assert.ok(got.length <= 10, `${got.length} updates in 2 s`)
  assert.equal(got[got.length - 1], 'd199', 'the last update of the step arrives')

  // The scanned-read sequence through the throttle (all at once): every step's last update arrives
  got.length = 0
  const steps = ['reading-assignment', 'reading-course', 'reading-course', 'reading-document', 'reading-document', 'reading-document', 'reading-course']
  steps.forEach((s, i) => push(30_000 + i, s, `${s}#${i}`))
  advance(40_000)
  assert.deepEqual(got, ['reading-assignment#0', 'reading-course#2', 'reading-document#5', 'reading-course#6'])
}

function positionCase(step: (name: string) => void): void {
  step('the position: a stage stands for a step only during a run; a pause is put back')
  let t = 0
  const pos = new ProgressPosition(() => (t += 5))
  assert.equal(pos.current(), undefined)
  assert.equal(pos.stepForStage('solving'), null, 'no run: no position')
  pos.step('writing')
  assert.equal(pos.current(), undefined, 'a step outside a run or sweep is not reported')
  pos.startTask({ course: COURSE, task: 'Quiz 3', taskIndex: 1, taskTotal: 1 })
  assert.equal(pos.stepForStage('solving'), 'writing')
  assert.equal(pos.stepForStage('filling'), 'filling')
  assert.equal(pos.stepForStage('retrying'), 'waiting')
  assert.equal(pos.stepForStage('reading'), 'reading-assignment')
  pos.step('filling', { item: 'Question 3', itemIndex: 3, itemTotal: 10 })
  const before = pos.current()!
  pos.step('waiting', { slowBecause: 'rate-limit' })
  assert.deepEqual([pos.current()!.step, pos.current()!.slowBecause, pos.current()!.item], ['waiting', 'rate-limit', undefined])
  pos.restore(before)
  assert.deepEqual(pos.current(), before, 'the interrupted step comes back with its start time')
  pos.startSweep()
  assert.equal(pos.current()!.step, 'finding-work')
  pos.step('finding-work', { course: 'ECON 320', item: 'ECON 320', itemIndex: 3, itemTotal: 6 })
  assert.deepEqual([pos.current()!.course, pos.current()!.itemIndex, pos.current()!.itemTotal], ['ECON 320', 3, 6])
  assert.equal(pos.current()!.task, undefined)
  pos.clear()
  assert.equal(pos.current(), undefined)
}

/**
 * A call that is being tried again (the engine answered "busy", the connection dropped) is said on
 * the step in hand, which keeps its item, counts and start time; the reason goes when the work
 * moves on, a reason the step gave itself stays, and a pause already shown is not touched.
 */
function engineBusyCase(step: (name: string) => void): void {
  step('a busy engine is said on the step in hand and goes when the work moves on')
  let t = 0
  const pos = new ProgressPosition(() => (t += 5))
  assert.equal(pos.markSlow('engine-busy'), false, 'nothing running: nothing to mark')
  pos.startTask({ course: 'MARS 140', task: 'Week 4 Response', taskIndex: 1, taskTotal: 2 })
  pos.step('checking', { item: 'Question 3', itemIndex: 3, itemTotal: 10 })
  const before = pos.current()!
  assert.equal(pos.markSlow('engine-busy'), true)
  assert.deepEqual(pos.current(), { ...before, slowBecause: 'engine-busy' }, 'only the reason is added')
  assert.equal(pos.markSlow('engine-busy'), false, 'already said: nothing is sent again')
  assert.equal(pos.markSlow('connection-lost'), true, 'another cause replaces it')
  pos.workMoved()
  assert.deepEqual(pos.current(), before, 'the work moved on: the reason is gone, the rest is as it was')

  // The step's own reason (pictures of pages) is not taken away by work moving on
  pos.step('reading-document', { item: 'A scan', page: 2, pageTotal: 9, slowBecause: 'scanned-pages' })
  pos.workMoved()
  assert.equal(pos.current()!.slowBecause, 'scanned-pages')
  // …and a busy engine during it is replaced by the step's own next update
  assert.equal(pos.markSlow('engine-busy'), true)
  pos.step('reading-document', { item: 'A scan', page: 3, pageTotal: 9, slowBecause: 'scanned-pages' })
  assert.equal(pos.current()!.slowBecause, 'scanned-pages')
  pos.workMoved()
  assert.equal(pos.current()!.slowBecause, 'scanned-pages')

  // A pause already on screen says why by itself
  pos.step('waiting', { slowBecause: 'rate-limit' })
  assert.equal(pos.markSlow('engine-busy'), false)
  assert.equal(pos.current()!.slowBecause, 'rate-limit')

  // The words the screens build from it
  pos.step('writing')
  pos.markSlow('engine-busy')
  const words = describeWhere(pos.current()!)
  assert.equal(words.slow, 'The free engine is busy right now. The app keeps trying by itself.')
  assert.equal(words.slowShort, 'engine is busy, trying again')
  pos.markSlow('connection-lost')
  assert.equal(describeWhere(pos.current()!).slowShort, 'connection dropped, trying again')
}

export const suite: TestSuite = {
  name: 'progress: where the harness is (course, task, step, document and page N of M, why slow)',
  run: async (ctx) => {
    const step = ctx.step ?? (() => {})
    positionCase(step)
    engineBusyCase(step)
    throttleCase(step)
    await sequenceCase(step)
  }
}
