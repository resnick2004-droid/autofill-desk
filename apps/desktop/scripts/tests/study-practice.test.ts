/**
 * Study practice on the Course Model (NOT-2 part study-v2, owner choice "model-checked practice"):
 * a model writes questions answer-first, each must quote its source word for word and have an answer the
 * quoted passage supports; dropped ones are counted, few survivors are filled in by rule-made cards with
 * a note; answers move FSRS cards and per-concept mastery; a grade the portal gives moves mastery once; a
 * practice quiz is made for an upcoming test in that test's words. A scripted Gemini endpoint stands in for
 * the model, so this proves what the host does with a model's answer, not a real model's instruction-following.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyCanvasSubmissions } from '../../electron/services/autofill/portal/course/connectors/canvas'
import { applyD2lGradeValues } from '../../electron/services/autofill/portal/course/connectors/d2l'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { resetRateLimitPacerForTests } from '../../electron/services/autofill/rate-limit'
import { checkDrafts } from '../../electron/services/autofill/portal/study/practice/question-check'
import { newStoredCard, reviewCard } from '../../electron/services/autofill/portal/study/practice/fsrs-schedule'
import { masteryOfConcept } from '../../electron/services/autofill/portal/study/practice/concept-mastery'
import { createPracticeWriter, draftsFromList } from '../../electron/services/autofill/portal/study/practice/question-writer'
import { buildQuiz, checkResponse, formatEffects, ratingOfGrade } from '../../electron/services/autofill/portal/study/practice/practice-session'
import { PracticeStore, type CoursePractice } from '../../electron/services/autofill/portal/study/practice/practice-store'
import type { PracticeDraft, PracticeItem } from '../../electron/services/autofill/portal/study/practice/practice-types'
import { NOTE_FEW_CHECKED } from '../../electron/services/autofill/portal/study/practice/unit-practice'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import type { ExamChecklistItem } from '../../electron/services/autofill/portal/study/study-planner'
import { asWriterReply } from '../eval/synthetic-study'
import type { TestSuite } from './suites'

const COURSE = 'ECON 210'
/** Monday 2031-03-03, 09:00 local. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000
const pad = (n: number): string => String(n).padStart(2, '0')
const localAt = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const UNIT_TEXT = [
  '--- Page 1 ---',
  'Demand Schedule: a table that lists the quantity buyers choose at each price of a good.',
  'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.',
  'Qd = 120 - 4P',
  'Example: when the price rises from 10 to 12, the quantity demanded falls from 80 to 72 units.'
].join('\n')
const SYLLABUS = ['ECON 210 — Principles of Microeconomics', '', 'Grading', 'Homework 30%', 'Midterm exam 30%', 'Final exam 40%'].join('\n')

function seed(model: CourseModel): void {
  const tree: CourseTree = {
    version: 1,
    sourceId: 'canvas',
    courseName: COURSE,
    courseUrl: 'https://lms.test/courses/210',
    readAt: NOW,
    nodes: [
      { id: 'file:syllabus', parentId: null, kind: 'file', title: 'Course syllabus', order: 0, readable: true },
      { id: 'm1', parentId: null, kind: 'module', title: 'Unit 1: Supply and Demand', order: 1, readable: false },
      { id: 'file:m1', parentId: 'm1', kind: 'file', title: 'Unit 1 slides', order: 0, readable: true },
      { id: 'assignment:7', parentId: 'm1', kind: 'assignment', title: 'Problem Set 1', order: 2, readable: true, description: 'Use the demand schedule and the equilibrium price from Unit 1.' },
      { id: 'assignment:8', parentId: 'm1', kind: 'assignment', title: 'Problem Set 2', order: 3, readable: true, description: 'Use the demand schedule to find the price where quantity demanded is 20.' }
    ]
  }
  model.tree.saveTree(tree)
  model.tree.saveItem(COURSE, { nodeId: 'file:syllabus', doc: { text: SYLLABUS, quality: 'text', kind: 'pdf', byteLength: SYLLABUS.length } })
  model.tree.saveItem(COURSE, { nodeId: 'file:m1', doc: { text: UNIT_TEXT, quality: 'text', kind: 'pdf', byteLength: UNIT_TEXT.length } })
}

const A = {
  equilibrium: 'the price at which the quantity supplied equals the quantity demanded',
  schedule: 'a table that lists the quantity buyers choose at each price of a good',
  formula: 'Qd = 120 - 4P',
  example: 'the quantity demanded falls from 80 to 72 units'
}

/** What a model would write for the unit: four sound questions, and four that must not reach a student. */
function drafts(conceptOf: (title: string) => string, sourceId: string): { sound: PracticeDraft[]; bad: PracticeDraft[]; second: PracticeDraft } {
  const eq = conceptOf('Equilibrium')
  const sched = conceptOf('Demand Schedule')
  const formula = conceptOf('Qd')
  const example = conceptOf('Example')
  return {
    second: { conceptId: eq, sourceId, anchor: A.equilibrium, format: 'true-false', answer: 'true', stem: 'Equilibrium price is where the quantity supplied equals the quantity demanded.', explanation: 'That is the definition in the course.' },
    sound: [
      { conceptId: eq, sourceId, anchor: A.equilibrium, format: 'multiple-choice', answer: 'Equilibrium price', stem: 'Which price makes the quantity supplied equal the quantity demanded?', choices: ['Equilibrium price', 'Sunk price', 'Reserve price', 'Ceiling price'], explanation: 'The course defines it as the price at which supply equals demand.' },
      { conceptId: sched, sourceId, anchor: A.schedule, format: 'true-false', answer: 'true', stem: 'A demand schedule lists the quantity buyers choose at each price of a good.', explanation: 'It is a table of quantity against price.' },
      { conceptId: formula, sourceId, anchor: A.formula, format: 'numeric', answer: '80', expression: '120 - 4*10', stem: 'Under Qd = 120 - 4P, what quantity is demanded at a price of 10?', explanation: 'Put P = 10 into the demand line.' },
      { conceptId: example, sourceId, anchor: A.example, format: 'short-answer', answer: 'It falls from 80 to 72 units', stem: 'What happens to the quantity demanded when the price rises from 10 to 12?', explanation: 'The course example shows it falling from 80 to 72 units.' }
    ],
    bad: [
      { conceptId: eq, sourceId, anchor: 'the price where a monopolist sets marginal revenue equal to marginal cost', format: 'multiple-choice', answer: 'Monopoly price', stem: 'Which price does a monopolist choose?', choices: ['Monopoly price', 'Equilibrium price', 'Sunk price'], explanation: 'Invented.' },
      { conceptId: eq, sourceId, anchor: A.equilibrium, format: 'multiple-choice', answer: 'Market clearing', stem: 'What is the price at which supply equals demand called?', choices: ['Equilibrium price', 'Sunk price', 'Reserve price'], explanation: 'The answer is not among the choices.' },
      { conceptId: eq, sourceId, anchor: A.equilibrium, format: 'multiple-choice', answer: 'Marginal revenue', stem: 'Which quantity equals the quantity supplied at equilibrium?', choices: ['Marginal revenue', 'Quantity demanded', 'Sunk cost'], explanation: 'Quoted passage does not say this.' },
      { conceptId: formula, sourceId, anchor: A.formula, format: 'numeric', answer: '90', expression: '120 - 4*10', stem: 'Under Qd = 120 - 4P, what quantity is demanded at a price of 10 (wrong sum)?', explanation: 'The answer disagrees with its own expression.' }
    ]
  }
}

const gemini = (questions: unknown[]): string =>
  JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ questions }) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } })

async function serve(handler: (n: number, body: string, res: http.ServerResponse) => void): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let n = 0
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => handler(++n, Buffer.concat(chunks).toString('utf8'), res))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const addr = srv.address()
  return { port: typeof addr === 'object' && addr ? addr.port : 0, hits: () => n, close: () => new Promise<void>((r) => srv.close(() => r())) }
}

const item = (p: Partial<PracticeItem> & Pick<PracticeItem, 'id' | 'conceptId'>): PracticeItem => ({ unitKey: 'm1', format: 'multiple-choice', stem: 'Stem long enough', answer: 'a', explanation: '', sourceId: 's', sourceTitle: 'S', anchor: 'anchor words here', madeBy: 'model', ...p })
const emptyData = (): CoursePractice => ({ version: 1, units: {}, cards: {}, log: [], applied: [] })

function pureCases(): void {
  // Answers are right or wrong exactly; a written one is left for a grade
  const mc = item({ id: 'q1', conceptId: 'c1', answer: 'Equilibrium price' })
  assert.equal(checkResponse(mc, ' equilibrium PRICE '), true)
  assert.equal(checkResponse(mc, 'Sunk price'), false)
  assert.equal(checkResponse(item({ id: 'q2', conceptId: 'c1', format: 'numeric', answer: '80' }), '80.0'), true)
  assert.equal(checkResponse(item({ id: 'q2', conceptId: 'c1', format: 'numeric', answer: '80' }), '81'), false)
  assert.equal(checkResponse(item({ id: 'q3', conceptId: 'c1', format: 'short-answer' }), 'anything'), null)

  // A grade of 90% is a good recall of what the work covered, 70% a hard one, 40% a miss
  assert.deepEqual([{ earned: 9, possible: 10 }, { earned: 7, possible: 10 }, { earned: 4, possible: 10 }].map(ratingOfGrade), ['good', 'hard', 'again'])

  // A concept answered right twice is solid; right once, then missed, is shaky
  let card = newStoredCard('q', 'c1', NOW)
  card = reviewCard(reviewCard(card, 'good', NOW), 'good', NOW + 2 * DAY)
  assert.equal(masteryOfConcept('c1', [card], NOW + 2 * DAY).level, 'solid')
  const missed = reviewCard(reviewCard(newStoredCard('q', 'c1', NOW), 'good', NOW), 'again', NOW + 2 * DAY)
  assert.equal(masteryOfConcept('c1', [missed], NOW + 2 * DAY).level, 'shaky')
  assert.equal(masteryOfConcept('c9', [card], NOW).level, 'unseen', 'a concept with no answered card is unseen')

  // Later recall: a format is credited with how the same concept went at least half a day after
  const log = [
    { at: NOW, itemId: 'a', conceptId: 'c1', format: 'multiple-choice' as const, correct: true, rating: 'good' as const },
    { at: NOW + DAY, itemId: 'b', conceptId: 'c1', format: 'short-answer' as const, correct: false, rating: 'again' as const },
    { at: NOW + DAY + 60_000, itemId: 'c', conceptId: 'c1', format: 'numeric' as const, correct: true, rating: 'good' as const }
  ]
  const fx = formatEffects(log)
  assert.deepEqual(fx.map((e) => [e.format, e.recalls, e.recalled]), [['multiple-choice', 1, 0]], 'only the answer a day later counts; one a minute later is the same sitting')

  // A quiz asks the least remembered first, one question per concept before a second of any
  const items = [item({ id: 'a1', conceptId: 'c1' }), item({ id: 'a2', conceptId: 'c1' }), item({ id: 'b1', conceptId: 'c2' })]
  const data = emptyData()
  data.cards['a1'] = reviewCard(newStoredCard('a1', 'c1', NOW), 'good', NOW)
  const quiz = buildQuiz({ items, data, conceptIds: [], nowMs: NOW + 5 * DAY, size: 3 })
  assert.deepEqual(quiz.map((q) => q.item.id).slice(0, 2).sort(), ['a2', 'b1'], 'unseen concepts first: a1 was answered, a2 and b1 never')
  assert.deepEqual(buildQuiz({ items, data, conceptIds: ['c2'], nowMs: NOW, size: 5 }).map((q) => q.item.id), ['b1'], 'only the test’s concepts')
}

/** NOT-94: the free model put a quote in the answer slot of true/false and multiple-choice questions, and the check dropped them as malformed. */
function writerPickCases(): void {
  const quote = 'the price at which the quantity supplied equals the quantity demanded'
  const [tf, mc, mcQuote, tfQuote, outOfRange, num] = draftsFromList([
    { format: 'true-false', stem: 'Equilibrium price is where supply equals demand.', isTrue: true },
    { format: 'multiple-choice', stem: 'Which price clears the market?', choices: ['Sunk price', 'Equilibrium price', 'Reserve price'], correctChoice: 1 },
    { format: 'multiple-choice', stem: 'Which price clears the market?', choices: ['Sunk price', 'Equilibrium price', 'Reserve price'], answer: quote },
    { format: 'true-false', stem: 'Equilibrium price is where supply equals demand.', answer: quote },
    { format: 'multiple-choice', stem: 'Which price clears the market?', choices: ['Sunk price', 'Equilibrium price', 'Reserve price'], correctChoice: 3 },
    { format: 'numeric', stem: 'What is Qd at P = 10?', answer: 80, expression: '120 - 4*10' }
  ])
  assert.equal(tf.answer, 'true')
  assert.equal(mc.answer, 'Equilibrium price')
  assert.equal(mcQuote.answer, undefined, 'a quote in the answer slot is not read as the pick')
  assert.equal(tfQuote.answer, undefined)
  assert.equal(outOfRange.answer, undefined, 'a choice number past the list is no pick')
  assert.equal(num.answer, '80')
  assert.equal(draftsFromList([{ format: 'true-false', stem: 'x', isTrue: false }])[0].answer, 'false')
  // The question stays dropped, never repaired
  assert.equal(checkDrafts([mcQuote, tfQuote, outOfRange].map((d) => ({ ...d, conceptId: 'c1', sourceId: 's1', anchor: A.equilibrium })), { courseKey: 'k', unitKey: 'u', sources: new Map([['s1', { title: 'S', text: UNIT_TEXT }]]), conceptIds: new Set(['c1']) }).items.length, 0)
}

function checkCases(): void {
  const text = UNIT_TEXT
  const sources = new Map([['s1', { title: 'Unit 1 slides', text }]])
  const ctx = { courseKey: 'econ-210', unitKey: 'm1', sources, conceptIds: new Set(['c1']) }
  const mk = (over: Partial<PracticeDraft>): PracticeDraft => ({ conceptId: 'c1', sourceId: 's1', anchor: A.equilibrium, format: 'multiple-choice', answer: 'Equilibrium price', stem: 'Which price makes supply equal demand?', choices: ['Equilibrium price', 'Sunk price', 'Reserve price'], explanation: 'x', ...over })
  const run = (d: PracticeDraft[]): ReturnType<typeof checkDrafts> => checkDrafts(d, ctx)
  assert.equal(run([mk({})]).items.length, 1)
  // The quote rule: an anchor not in the named source, a source the unit does not hold, or one under 12 characters is dropped
  assert.equal(run([mk({ anchor: 'the price a monopolist sets by marginal revenue' })]).droppedNoAnchor, 1)
  assert.equal(run([mk({ sourceId: 's9' })]).droppedNoAnchor, 1)
  assert.equal(run([mk({ anchor: 'the price' })]).droppedNoAnchor, 1)
  // The anchor is matched case- and spacing-insensitively, as concepts are, and the page is where it really is
  assert.equal(run([mk({ anchor: 'THE PRICE AT WHICH   the quantity supplied equals the quantity demanded' })]).items.length, 1)
  assert.equal(run([mk({ anchor: 'the price at which the quantity supplied equals the quantity demanded' })]).items[0].page, undefined, 'one page: no page number is claimed')
  // Answers that do not follow from the quote, or are not well formed
  assert.equal(run([mk({ answer: 'Marginal revenue', choices: ['Marginal revenue', 'Sunk price', 'Reserve price'] })]).droppedOther, 1)
  assert.equal(run([mk({ answer: 'Monopoly price' })]).droppedOther, 1)
  assert.equal(run([mk({ choices: ['Equilibrium price', 'equilibrium price!', 'Sunk price'] })]).droppedOther, 1, 'two choices that read the same')
  assert.equal(run([mk({ format: 'numeric', answer: '90', expression: '120 - 4*10', anchor: A.formula })]).droppedOther, 1, 'the calculator disagrees with the answer')
  assert.equal(run([mk({ conceptId: 'not-a-concept' })]).droppedOther, 1)
  assert.equal(run([mk({}), mk({})]).droppedOther, 1, 'the same question twice is kept once')
}

export const suite: TestSuite = {
  name: 'study practice (answer-first, anchored, checked, FSRS, graded results)',
  async run() {
    pureCases()
    writerPickCases()
    checkCases()

    const dir = mkdtempSync(join(tmpdir(), 'af-study-practice-'))
    const ctl = new AbortController()
    try {
      // 1. Four sound questions and four that must not reach the student: three survive, the unit is thin
      resetRateLimitPacerForTests()
      const base1 = join(dir, 'one')
      mkdirSync(base1, { recursive: true })
      const model = new CourseModel(base1)
      seed(model)
      await model.refresh(COURSE)
      const index = model.concepts.load(COURSE)!
      const conceptOf = (t: string): string => index.entries.find((e) => e.title.toLowerCase().includes(t.toLowerCase()))?.id ?? index.entries[0].id
      const unit = index.units?.find((u) => u.id === 'm1')!
      assert.ok(unit && index.entries.some((e) => e.unitId === 'm1'), 'the unit has concepts')
      const sourceId = 'file:m1'
      const set = drafts(conceptOf, sourceId)
      const bodies: string[] = []
      const srv = await serve((_, body, res) => {
        bodies.push(body)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(gemini([set.sound[0], set.second, set.sound[3], ...set.bad].map(asWriterReply)))
      })
      try {
        let now = NOW
        const items: ExamChecklistItem[] = [{ id: 'i1', title: 'Midterm exam: multiple choice and short answer', course: COURSE, itemType: 'Assignment', bucket: 'task', status: 'pending', dueAt: localAt(NOW + 10 * DAY) }]
        const study = new StudyService({
          baseDir: base1,
          model,
          checklist: () => items,
          sheetsDir: (c) => join(base1, 'sheets', c),
          now: () => now,
          renderPdf: async () => null,
          practiceWriter: () => createPracticeWriter({ apiKey: 'AIzaScriptedKeyForTests', signal: ctl.signal, endpointOverride: { gemini: `http://127.0.0.1:${srv.port}` } })
        })
        const exam = (await study.overview()).exams[0]
        assert.ok(exam)
        const quiz = await study.practiceQuiz({ course: COURSE, examId: exam.id })
        assert.ok(srv.hits() >= 1)
        assert.ok(bodies.some((b) => b.includes('Midterm exam: multiple choice and short answer')), 'the model is shown the test’s own words, so it writes in that format')
        const model3 = quiz.questions.filter((q) => q.madeBy === 'model')
        assert.equal(model3.length, 3, 'the three sound questions stand, the four bad ones do not')
        for (const q of quiz.questions) assert.ok(!('answer' in q) && !('anchor' in q), 'the answer and the quote are not sent before the student answers')
        assert.ok(quiz.notes.includes(NOTE_FEW_CHECKED), 'a short note says why rule-made cards fill in')
        assert.ok(quiz.questions.some((q) => q.madeBy === 'rules'), 'rule-made cards fill in where few survive')
        const course1 = await study.practice(COURSE)
        const u = course1.units.find((x) => x.unitId === 'm1')!
        assert.equal(u.droppedNoAnchor, 1, 'one question lost for a missing anchor is counted')
        assert.equal(u.droppedOther, 3)
        assert.equal(u.checked, 3)
        const hits = srv.hits()
        await study.practiceQuiz({ course: COURSE, examId: exam.id })
        assert.equal(srv.hits(), hits, 'the unit is asked once for the same text and test')

        // Answers: exact for an objective question; the quote and explanation come with the result
        const mcq = quiz.questions.find((q) => q.format === 'multiple-choice')!
        const wrong = await study.practiceAnswer({ course: COURSE, itemId: mcq.id, response: 'Sunk price' })
        assert.equal(wrong.correct, false)
        assert.equal(wrong.answer, 'Equilibrium price')
        assert.equal(wrong.cite.quote, A.equilibrium)
        assert.equal(wrong.cite.sourceTitle, 'Unit 1 slides')
        assert.ok(wrong.explanation.length > 0)
        assert.equal(wrong.concept?.level, 'shaky', 'a miss leaves the concept shaky')
        assert.ok(wrong.followUp && wrong.followUp.id !== mcq.id && wrong.followUp.stem.length > 0, 'a miss gets one more question on the same concept')
        now += 2 * DAY
        const right1 = await study.practiceAnswer({ course: COURSE, itemId: mcq.id, response: 'equilibrium price' })
        assert.equal(right1.correct, true)
        now += 6 * DAY
        const right2 = await study.practiceAnswer({ course: COURSE, itemId: mcq.id, response: 'Equilibrium price' })
        assert.equal(right2.concept?.level, 'solid', 'right on two later days')
        // A written answer with no grader waits for the student's own rating, and nothing is recorded until then
        const written = (await study.practiceQuiz({ course: COURSE, examId: exam.id, size: 30 })).questions.find((q) => q.format === 'short-answer')!
        assert.ok(written)
        const pending = await study.practiceAnswer({ course: COURSE, itemId: written.id, response: 'It drops' })
        assert.deepEqual([pending.correct, pending.needsSelfRating], [null, true])
        const rated = await study.practiceAnswer({ course: COURSE, itemId: written.id, response: 'It drops', selfRating: 'good' })
        assert.equal(rated.correct, true)
        // Kept across launches
        const reopened = new StudyService({ baseDir: base1, model, checklist: () => items, sheetsDir: (c) => join(base1, 'sheets', c), now: () => now })
        assert.ok((await reopened.practice(COURSE)).concepts.some((c) => c.level === 'solid'), 'the answers are still there after another start')
        // What the Study page reads: answers given, what is due and when, the tests' units, today's habit
        const page = await reopened.practice(COURSE)
        assert.equal(page.answered, 4, 'every answer is counted, the one waiting for a rating is not')
        assert.ok(page.nextReviewAt || page.dueNow > 0, 'a scheduled card gives a next review or is due now')
        assert.ok(page.examUnits?.[exam.id]?.includes('m1'), 'the test’s plan names its units')
        assert.deepEqual(page.outside, [], 'no outside source is collected yet')
        const habit = (await reopened.overview()).habit
        assert.ok(habit && habit.practicedToday && habit.streakDays >= 1, 'practice today is a streak day')
        assert.equal(habit.minutesToday, 2, 'two answers today (the other two were days earlier), 45 seconds each')

        // 2. A grade the portal gives moves mastery once, for the concepts of the graded work
        const graded = applyCanvasSubmissions(
          [{ id: 'assignment:7', kind: 'assignment', title: 'Problem Set 1' }],
          [{ id: 7, name: 'Problem Set 1', points_possible: 10, submission: { workflow_state: 'graded', score: 4, graded_at: '2031-03-05T12:00:00Z', submitted_at: '2031-03-04T12:00:00Z' } }]
        ).items
        assert.deepEqual(graded[0].result, { earned: 4, possible: 10, gradedAt: '2031-03-05T12:00:00.000Z' })
        const fresh = model.recordResults(COURSE, graded)
        assert.equal(fresh.length, 1)
        assert.equal(model.recordResults(COURSE, graded).length, 0, 'the same grade read again is not news')
        const link = model.linkFor(COURSE, 'node:assignment:7')
        const scheduleId = conceptOf('Demand Schedule')
        assert.ok(link && link.conceptIds.includes(scheduleId), 'the graded work is linked to the concepts it covers')
        const levelOf = async (s: StudyService): Promise<string | undefined> => (await s.practice(COURSE)).concepts.find((c) => c.conceptId === scheduleId)?.level
        assert.equal(await levelOf(reopened), 'shaky', 'a 40% grade on work that covers it moves a concept never practised')
        assert.deepEqual((await reopened.practice(COURSE)).grades.map((g) => [g.title, g.earned, g.possible]), [['Problem Set 1', 4, 10]], 'the grade read back is shown')

        // 2b. A D2L grade (own grade value joined by its upload folder's grade item) moves the work's concepts once, comment kept
        const d2lGraded = applyD2lGradeValues(
          [{ id: 'assignment:8', kind: 'assignment', title: 'Problem Set 2' }],
          [{ GradeObjectIdentifier: 9001, GradeObjectName: 'PS2 (gradebook name)', PointsNumerator: 2, PointsDenominator: 10, Comments: { Text: 'Check the units on your price.', Html: '' }, LastModified: '2031-03-06T12:00:00.000Z' }],
          new Map([['assignment:8', '9001']])
        )
        assert.deepEqual(d2lGraded[0].result, { earned: 2, possible: 10, gradedAt: '2031-03-06T12:00:00.000Z', feedback: 'Check the units on your price.' })
        assert.equal(model.recordResults(COURSE, d2lGraded).length, 1)
        assert.equal(model.recordResults(COURSE, d2lGraded).length, 0, 'the same D2L grade read again is not news')
        const afterD2l = await reopened.practice(COURSE)
        assert.deepEqual(afterD2l.grades.map((g) => [g.title, g.earned, g.possible]).sort(), [['Problem Set 1', 4, 10], ['Problem Set 2', 2, 10]], 'the D2L grade is shown beside the Canvas one')
        const d2lCards = JSON.stringify(new PracticeStore(base1).load(COURSE).cards)
        await reopened.practice(COURSE)
        assert.equal(JSON.stringify(new PracticeStore(base1).load(COURSE).cards), d2lCards, 'the D2L grade counts once')
        const cardsFile = JSON.stringify(new PracticeStore(base1).load(COURSE).cards)
        await reopened.practice(COURSE)
        assert.equal(JSON.stringify(new PracticeStore(base1).load(COURSE).cards), cardsFile, 'the grade counts once')
      } finally {
        await srv.close()
      }

      // 3. When enough questions survive no rule-made card is added and there is no note
      resetRateLimitPacerForTests()
      const base2 = join(dir, 'two')
      mkdirSync(base2, { recursive: true })
      const model2 = new CourseModel(base2)
      seed(model2)
      await model2.refresh(COURSE)
      const idx2 = model2.concepts.load(COURSE)!
      const set2 = drafts((t) => idx2.entries.find((e) => e.title.toLowerCase().includes(t.toLowerCase()))?.id ?? idx2.entries[0].id, 'file:m1')
      const srv2 = await serve((_, __, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(gemini([...set2.sound, set2.bad[0]].map(asWriterReply)))
      })
      try {
        const study2 = new StudyService({ baseDir: base2, model: model2, checklist: () => [], sheetsDir: (c) => join(base2, 'sheets', c), now: () => NOW, practiceWriter: () => createPracticeWriter({ apiKey: 'AIzaScriptedKeyForTests', signal: ctl.signal, endpointOverride: { gemini: `http://127.0.0.1:${srv2.port}` } }) })
        const quiz2 = await study2.practiceQuiz({ course: COURSE })
        assert.equal(quiz2.questions.length, 4)
        assert.ok(quiz2.questions.every((q) => q.madeBy === 'model'))
        assert.deepEqual(quiz2.notes, [])
        const unit2 = (await study2.practice(COURSE)).units.find((x) => x.unitId === 'm1')!
        assert.deepEqual([unit2.checked, unit2.droppedNoAnchor, unit2.note], [4, 1, undefined])
      } finally {
        await srv2.close()
      }

      // 4. With no model the student still gets cards, made from the pages, and is told why
      const base3 = join(dir, 'three')
      mkdirSync(base3, { recursive: true })
      const model3 = new CourseModel(base3)
      seed(model3)
      await model3.refresh(COURSE)
      const study3 = new StudyService({ baseDir: base3, model: model3, checklist: () => [], sheetsDir: (c) => join(base3, 'sheets', c), now: () => NOW })
      const quiz3 = await study3.practiceQuiz({ course: COURSE })
      assert.ok(quiz3.questions.length > 0 && quiz3.questions.every((q) => q.madeBy === 'rules'))
      assert.equal(quiz3.notes.length, 1)
    } finally {
      ctl.abort()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
