/**
 * One Course Model shared by Automate and Study (NOT-5): units, objectives, concepts with page anchors,
 * links from each task to the concepts it covers, calendar feeds and student files as sources.
 * Zero network. Intent: the captain's NOT-2 ask for one store both read; S4 (Automate is never sent
 * distilled text beside its sources).
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import { courseKeyOf } from '../../electron/services/autofill/portal/course-model/tree-store'
import { parseIcal } from '../../electron/services/autofill/portal/course-model/ical'
import { pruneCourseReads } from '../../electron/services/autofill/portal/course-model/read-hygiene'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const COURSE = 'ECON 210'
const UNITS = [
  { id: 'm1', title: 'Unit 1: Supply and Demand', text: ['Demand Schedule: a table that lists the quantity buyers choose at each price of a good.', 'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.'] },
  { id: 'm2', title: 'Unit 2: Elasticity', text: ['Price Elasticity of Demand: the percentage change in quantity demanded divided by the percentage change in price.', 'Inelastic Demand: demand whose quantity changes by a smaller percentage than its price does.'] },
  { id: 'm3', title: 'Unit 3: Costs', text: ['Marginal Cost: the extra cost of producing one more unit of output in the short run.', 'Sunk Cost: a cost that was already paid and is not counted in what is chosen next.'] }
]
const SYLLABUS = [
  'ECON 210 — Principles of Microeconomics',
  '',
  'Learning objectives',
  '- Explain how a market price settles where supply meets demand',
  '- Calculate the price elasticity of demand from two observations',
  ''
].join('\n')

function seed(model: CourseModel): void {
  const tree: CourseTree = {
    version: 1,
    sourceId: 'd2l',
    courseName: COURSE,
    courseUrl: 'https://lms.test/courses/210',
    readAt: 1,
    nodes: [
      { id: 'file:syllabus', parentId: null, kind: 'file', title: 'Course syllabus', order: 0, readable: true },
      ...UNITS.flatMap((u, i) => [
        { id: u.id, parentId: null, kind: 'module' as const, title: u.title, order: i + 1, readable: false },
        { id: `file:${u.id}`, parentId: u.id, kind: 'file' as const, title: `${u.title} slides`, order: 0, readable: true }
      ])
    ]
  }
  model.tree.saveTree(tree)
  model.tree.saveItem(COURSE, { nodeId: 'file:syllabus', doc: { text: SYLLABUS, quality: 'text', kind: 'pdf', byteLength: SYLLABUS.length } })
  for (const u of UNITS) {
    const text = ['--- Page 1 ---', ...u.text].join('\n')
    model.tree.saveItem(COURSE, { nodeId: `file:${u.id}`, doc: { text, quality: 'text', kind: 'pdf', byteLength: text.length } })
  }
}

const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'SUMMARY:Elasticity problem set', 'DTSTART:20261203T235900Z', 'END:VEVENT', 'BEGIN:VEVENT', 'DTSTART:20261204', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')

/** A test the timeline found has only a title; the portal's words on the quiz page of that name become what it is said to be like. */
function examLinkCarriesQuizPageWords(): void {
  const dir = mkdtempSync(join(tmpdir(), 'af-course-model-exam-'))
  try {
    const model = new CourseModel(dir)
    const quiz = { id: 'quiz:q2', parentId: null, kind: 'quiz' as const, title: 'Quiz 2: Elasticity', order: 0, readable: false, description: 'Eight questions. You have 30 minutes once you start.' }
    model.tree.saveTree({ version: 1, sourceId: 'x', courseName: COURSE, courseUrl: 'https://lms.example.test/c', readAt: 1, nodes: [quiz] })
    assert.equal(model.linkTask(COURSE, { key: 'exam:e1', title: 'quiz 2 - elasticity', kind: 'exam' }).about, quiz.description)
    assert.equal(model.linkTask(COURSE, { key: 'exam:e2', title: 'Midterm', kind: 'exam' }).about, undefined, 'a test with no quiz page of its name keeps no words')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'course-model (one store for Automate and Study)',
  async run() {
    examLinkCarriesQuizPageWords()
    const dir = mkdtempSync(join(tmpdir(), 'af-course-model-'))
    try {
      const model = new CourseModel(dir)
      seed(model)
      assert.equal(model.knows(COURSE), false, 'nothing is known before the course is refreshed')
      assert.deepEqual(model.coveredNodeIds(COURSE, { title: 'Elasticity problem set' }), [], 'no model: selection hint is empty, selection is as it was')

      // Units, objectives and concepts with page anchors come from the saved course
      const r = await model.refresh(COURSE)
      assert.equal(r.units, 3)
      assert.ok(r.objectives >= 2, 'syllabus objectives are read')
      const idx = model.concepts.load(COURSE)!
      assert.ok(idx.units!.some((u) => u.title === 'Unit 2: Elasticity'))
      const ped = idx.entries.find((e) => /elasticity of demand/i.test(e.title))!
      assert.ok(ped, 'a concept per definition')
      assert.equal(ped.citations[0].sourceId, 'file:m2')
      assert.equal(ped.citations[0].page, 1, 'the page anchor is kept')

      // The task → concept link names the unit and the source (Automate's source hint)
      const cov = model.coverageOf(COURSE, { title: 'Elasticity problem set', instructions: 'Compute the price elasticity of demand.' })
      assert.ok(cov.conceptIds.includes(ped.id))
      assert.equal(cov.sourceIds[0], 'file:m2')
      assert.deepEqual(model.coveredNodeIds(COURSE, { title: 'Elasticity problem set', instructions: 'Compute the price elasticity of demand.' })[0], 'file:m2')
      // A task with no overlap with the course links to nothing, never to the nearest unit
      assert.equal(model.coverageOf(COURSE, { title: 'Reflection on a gallery visit', instructions: 'Describe a painting you saw.' }).how, 'none')
      const link = model.linkTask(COURSE, { title: 'Midterm exam', instructions: 'Covers Unit 1 and Unit 2', kind: 'exam' })
      assert.deepEqual(link.unitIds.sort(), ['m1', 'm2'])
      assert.equal(model.linkFor(COURSE, link.key)!.title, 'Midterm exam')

      // Automate picks the covered source and is sent source text only
      const tree = model.tree.loadTree(COURSE)!
      const picked = selectForAssignment(tree, { title: 'Weekly problem set', instructions: 'Compute the price elasticity of demand.', coveredNodeIds: ['file:m2'] })
      const without = selectForAssignment(tree, { title: 'Weekly problem set', instructions: 'Compute the price elasticity of demand.' })
      assert.ok(!without.picks.some((p) => p.nodeId === 'file:m2'), 'without the model the same task does not reach Unit 2')
      assert.ok(picked.picks.some((p) => p.nodeId === 'file:m2' && p.role === 'unit-material'))

      // The LMS calendar feed: dated items; text that is not a calendar is rejected whole
      assert.equal(model.addCalendarFeed(COURSE, 'canvas', '<html>sign in</html>'), null)
      assert.deepEqual(parseIcal(ICS, 'f')!.skipped, 1)
      assert.deepEqual(model.addCalendarFeed(COURSE, 'canvas', ICS), { events: 1, skipped: 1 })
      assert.equal(model.concepts.load(COURSE)!.events![0].startsAt, '2026-12-03T23:59:00Z')

      // A file the student adds is a source of its own origin
      const file = join(dir, 'my-notes.txt')
      writeFileSync(file, 'Consumer surplus: the gap between what a buyer would pay and the price paid, summed over all buyers of a good.', 'utf8')
      assert.ok(model.addStudentFile(COURSE, file, 'My notes'))
      await model.refresh(COURSE)
      const origins = model.sourcesOf(COURSE).map((s) => s.origin)
      assert.ok(origins.includes('student-file') && origins.includes('calendar') && origins.includes('session'))

      // One folder holds everything; the four old places are not created
      const listing = readdirSync(dir).filter((n) => !n.startsWith('af-')).sort()
      assert.deepEqual(listing.filter((n) => /^course-(context|snapshots|knowledge|map)|campus-memory/.test(n)), [])
      assert.ok(existsSync(join(dir, 'course-model', courseKeyOf(COURSE), 'model.json')))

      // Study and Automate read the same file: a fresh model sees what this one saved
      assert.equal(new CourseModel(dir).knows(COURSE), true)

      // Old page reads age out and are capped in size, oldest first; notes and sources never go
      const modelFile = join(dir, 'course-model', courseKeyOf(COURSE), 'model.json')
      const aged = pruneCourseReads({ userDataDir: dir, nowMs: Date.now() + 400 * 86_400_000, dryRun: true })
      assert.ok(aged.some((r) => r.path.endsWith('tree.json') && r.reason === 'age'))
      assert.ok(existsSync(join(dir, 'course-model', courseKeyOf(COURSE), 'tree.json')), 'a dry run removes nothing')
      const capped = pruneCourseReads({ userDataDir: dir, maxBytes: 10 })
      assert.ok(capped.length > 0 && capped.every((r) => r.reason === 'size'), 'over the byte cap the reads go, whatever their age')
      assert.ok(!existsSync(join(dir, 'course-model', courseKeyOf(COURSE), 'tree.json')))
      assert.ok(existsSync(modelFile))
      assert.ok(existsSync(join(dir, 'course-model', courseKeyOf(COURSE), 'sources.json')))

      // The cap removes the older read and keeps the newer one
      const capDir = mkdtempSync(join(tmpdir(), 'af-course-cap-'))
      try {
        const now = Date.now() / 1000
        for (const [key, ageDays] of [['older', 10], ['newer', 1]] as const) {
          mkdirSync(join(capDir, 'course-model', key), { recursive: true })
          const tree = join(capDir, 'course-model', key, 'tree.json')
          writeFileSync(tree, 'x'.repeat(100), 'utf8')
          utimesSync(tree, now - ageDays * 86_400, now - ageDays * 86_400)
        }
        const removed = pruneCourseReads({ userDataDir: capDir, maxBytes: 150 })
        assert.deepEqual(removed.map((r) => r.path.split(/[\\/]/).slice(-2, -1)[0]), ['older'])
        assert.ok(!existsSync(join(capDir, 'course-model', 'older', 'tree.json')))
        assert.ok(existsSync(join(capDir, 'course-model', 'newer', 'tree.json')))
      } finally {
        rmSync(capDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
