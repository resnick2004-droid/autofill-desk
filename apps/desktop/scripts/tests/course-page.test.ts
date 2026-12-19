/**
 * Courses (NOT-10 part ui-courses on the NOT-5 Course Model): what a course's page holds, read from what is
 * saved. The AI rule is the syllabus's own paragraph with the file it came from; the instructor's comment is
 * the newest one that is not the student's; a grade is marked once it moved practice; units show their files and
 * work; the next test has a readiness. Invented course; a temp folder; no network.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyCanvasSubmissions, instructorComment } from '../../electron/services/autofill/portal/course/connectors/canvas'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import { splitCourseName } from '../../electron/services/autofill/portal/course-model/course-page'
import { findAiRule } from '../../electron/services/autofill/portal/course-model/course-rule'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import type { ExamChecklistItem } from '../../electron/services/autofill/portal/study/study-planner'
import type { TestSuite } from './suites'

const COURSE = 'ECON 210 — Principles of Microeconomics'
const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000
const pad = (n: number): string => String(n).padStart(2, '0')
const localAt = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const SYLLABUS = [
  'ECON 210 — Principles of Microeconomics',
  '',
  'Grading',
  'Homework 30%',
  '--- Page 4 ---',
  'AI policy',
  '',
  'Generative AI tools may be used to check your grammar, but you must name the tool you used. Using AI to solve graded work is not allowed.',
  '',
  'Office hours are on Tuesday.'
].join('\n')
const UNIT_TEXT = [
  '--- Page 1 ---',
  'Demand Schedule: a table that lists the quantity buyers choose at each price of a good.',
  'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.',
  'Qd = 120 - 4P'
].join('\n')

function seed(model: CourseModel): void {
  const tree: CourseTree = {
    version: 1,
    sourceId: 'canvas',
    courseName: COURSE,
    courseUrl: 'https://lms.test/courses/210',
    readAt: NOW,
    nodes: [
      { id: 'file:syllabus', parentId: null, kind: 'file', title: 'Course syllabus', order: 0, readable: true, url: 'https://lms.test/files/1' },
      { id: 'm1', parentId: null, kind: 'module', title: 'Week 1: Supply and Demand', order: 1, readable: false },
      { id: 'file:m1', parentId: 'm1', kind: 'file', title: 'Week 1 slides', order: 0, readable: true, url: 'https://lms.test/files/2' },
      { id: 'assignment:7', parentId: 'm1', kind: 'assignment', title: 'Problem Set 1', order: 2, readable: true, dueAt: localAt(NOW + 3 * DAY), description: 'Use the demand schedule and the equilibrium price from Week 1.' },
      { id: 'm2', parentId: null, kind: 'module', title: 'Week 2: Elasticity', order: 3, readable: false },
      { id: 'quiz:9', parentId: 'm2', kind: 'quiz', title: 'Week 2 quiz', order: 0, readable: false }
    ]
  }
  model.tree.saveTree(tree)
  model.tree.saveItem(COURSE, { nodeId: 'file:syllabus', doc: { text: SYLLABUS, quality: 'text', kind: 'pdf', byteLength: SYLLABUS.length } })
  model.tree.saveItem(COURSE, { nodeId: 'file:m1', doc: { text: UNIT_TEXT, quality: 'text', kind: 'pdf', byteLength: UNIT_TEXT.length } })
}

function ruleCases(): void {
  // The syllabus's own paragraph, its heading with it, and the page it was on
  assert.deepEqual(findAiRule([{ title: 'Course syllabus', text: SYLLABUS }]), {
    text: 'AI policy: Generative AI tools may be used to check your grammar, but you must name the tool you used. Using AI to solve graded work is not allowed.',
    foundIn: 'Course syllabus',
    page: 4
  })
  // A passing mention is not a rule; "ai" inside another language's word is not AI
  assert.equal(findAiRule([{ title: 'Slides', text: 'Chapter 5 shows how AI changes labour markets.\n\nJ’ai lu le chapitre deux hier.' }]), null)
  // No text, no rule
  assert.equal(findAiRule([{ title: 'Empty', text: '' }]), null)
  // The first source wins a tie: the syllabus is listed first
  const other = 'Policy: you must not use ChatGPT on exams.'
  assert.equal(findAiRule([{ title: 'Syllabus', text: 'AI use is not allowed on exams.' }, { title: 'Page', text: other }])?.foundIn, 'Syllabus')
}

function nameCases(): void {
  assert.deepEqual(splitCourseName('ECON 210 — Principles of Microeconomics (Section 351, Spring)'), { code: 'ECON 210', name: 'Principles of Microeconomics (Section 351, Spring)' })
  assert.deepEqual(splitCourseName('HIST152: Early America'), { code: 'HIST152', name: 'Early America' })
  assert.deepEqual(splitCourseName('Introduction to Biology'), { code: '', name: 'Introduction to Biology' })
}

function feedbackCases(): void {
  const sub = {
    workflow_state: 'graded',
    score: 18,
    graded_at: '2031-03-01T10:00:00Z',
    user_id: 5,
    submission_comments: [
      { author_id: 5, comment: 'Thanks, one question about 3b?', created_at: '2031-03-02T10:00:00Z' },
      { author_id: 9, comment: 'Good graphs.', created_at: '2031-03-01T11:00:00Z' },
      { author_id: 9, comment: '  Show the midpoint\n  formula once.  ', created_at: '2031-03-01T12:00:00Z' }
    ]
  }
  // The newest comment of someone other than the student, whitespace tidied; the student's own reply is never feedback
  assert.equal(instructorComment(sub), 'Show the midpoint formula once.')
  // Without the student's id there is no telling whose comment it is, so none is shown
  assert.equal(instructorComment({ ...sub, user_id: null }), '')
  const { items } = applyCanvasSubmissions([{ id: 'assignment:7', kind: 'assignment', title: 'Problem Set 1' }], [{ id: 7, points_possible: 20, submission: sub }])
  assert.deepEqual(items[0].result, { earned: 18, possible: 20, gradedAt: '2031-03-01T10:00:00.000Z', feedback: 'Show the midpoint formula once.' })
}

export const suite: TestSuite = {
  name: 'course page (units by week, next test, AI rule, grades and feedback)',
  async run() {
    ruleCases()
    nameCases()
    feedbackCases()

    const dir = mkdtempSync(join(tmpdir(), 'af-course-page-'))
    try {
      mkdirSync(dir, { recursive: true })
      const model = new CourseModel(dir)
      seed(model)
      await model.refresh(COURSE)
      const items: ExamChecklistItem[] = [{ id: 'i1', title: 'Midterm exam: multiple choice and short answer', course: COURSE, itemType: 'Assignment', bucket: 'task', status: 'pending', dueAt: localAt(NOW + 10 * DAY) }]
      const study = new StudyService({ baseDir: dir, model, checklist: () => items, sheetsDir: (c) => join(dir, 'sheets', c), now: () => NOW })
      await study.overview()

      const before = await study.coursePage(COURSE)
      assert.deepEqual([before.code, before.name, before.portal], ['ECON 210', 'Principles of Microeconomics', 'lms.test'])
      assert.ok(before.ready && before.filesRead >= 2, 'the syllabus and the slides were read')
      assert.equal(before.rule?.foundIn, 'Course syllabus')
      assert.equal(before.rule?.page, 4)
      assert.deepEqual(before.units.map((u) => u.title), ['Week 1: Supply and Demand', 'Week 2: Elasticity'])
      const w1 = before.units[0]
      assert.deepEqual(w1.files.map((f) => [f.title, f.read]), [['Week 1 slides', true]])
      assert.deepEqual(w1.work.map((w) => [w.key, w.title, w.kind]), [['node:assignment:7', 'Problem Set 1', 'assignment']])
      assert.deepEqual(before.units[1].work.map((w) => w.kind), ['quiz'], 'a quiz with no file of its own still shows in its week')
      assert.ok(w1.concepts > 0 && w1.progress === 0, 'nothing practised yet: the bar is empty')
      assert.deepEqual(before.grades, [])
      assert.equal(before.nextTest?.daysLeft, 10)
      assert.equal(before.nextTest?.readiness, 0, 'a test with concepts to practise and none practised is 0% ready')

      // The portal gives a grade and a comment: it shows once, moves practice, and the unit's work carries the score
      const fresh = model.recordResults(COURSE, [{ id: 'assignment:7', title: 'Problem Set 1', result: { earned: 18, possible: 20, gradedAt: '2031-03-02T10:00:00.000Z' } }])
      assert.equal(fresh.length, 1)
      assert.equal(model.recordResults(COURSE, [{ id: 'assignment:7', title: 'Problem Set 1', result: { earned: 18, possible: 20 } }]).length, 0, 'the same grade read again is not news')
      assert.equal(model.recordResults(COURSE, [{ id: 'assignment:7', title: 'Problem Set 1', result: { earned: 18, possible: 20, feedback: 'Show the midpoint formula once.' } }]).length, 0, 'a comment that arrives later is not a new grade')

      const after = await study.coursePage(COURSE)
      assert.deepEqual(after.grades.map((g) => [g.title, g.earned, g.possible, g.feedback, g.fedPractice]), [['Problem Set 1', 18, 20, 'Show the midpoint formula once.', true]])
      assert.deepEqual(after.units[0].work[0].score, { earned: 18, possible: 20 })
      assert.ok(after.units[0].progress > 0, 'a 90% grade on work covering the unit moved its bar')
      assert.ok((after.nextTest?.readiness ?? 0) > 0, 'and the test that covers the unit is that much more ready')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
