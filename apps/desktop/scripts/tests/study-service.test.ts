/**
 * Study service (PLAN.md S5): what the Study tab asks for, answered from local stores only.
 * A saved course and a checklist go in; exams with plans, the course's topics, a session, the
 * answers, the guide, the cheat sheet files and the student's notes come out. No window, no
 * network, no model.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { STUDY_CHANNELS } from '@copilot/shared'
import { studyRequestHandlers } from '../../electron/ipc/study-handlers'
import { courseKeyOf } from '../../electron/services/autofill/portal/course-model/tree-store'
import type { TreeStore } from '../../electron/services/autofill/portal/course-model/tree-store'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { studyNotesFor } from '../../electron/services/autofill/portal/study/study-grounding'
import type { ExamChecklistItem } from '../../electron/services/autofill/portal/study/study-planner'
import { StudyService, STUDY_DAILY_MINUTES_MAX, STUDY_DAILY_MINUTES_MIN } from '../../electron/services/autofill/portal/study/study-service'
import { StudyTimelineStore } from '../../electron/services/autofill/portal/study/study-timeline-store'
import { PendingAnswers } from '../../src/autofill/tabs/study/pending-answers'
import type { TestSuite } from './suites'

/** Monday 2031-03-03, 09:00 local. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000
const pad = (n: number): string => String(n).padStart(2, '0')
const localAt = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const UNITS: Array<{ id: string; title: string; file: string; text: string[] }> = [
  {
    id: 'm1',
    title: 'Unit 1: Supply and Demand',
    file: 'Unit 1 slides',
    text: [
      'Demand Schedule: a table that lists the quantity buyers choose at each price of a good.',
      'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.',
      'Qd = 120 - 4P',
      'Example: when the price rises from 10 to 12, the quantity demanded falls from 80 to 72 units.'
    ]
  },
  {
    id: 'm2',
    title: 'Unit 2: Elasticity',
    file: 'Unit 2 slides',
    text: [
      'Price Elasticity of Demand: the percentage change in quantity demanded divided by the percentage change in price.',
      'Inelastic Demand: demand whose quantity changes by a smaller percentage than its price does.',
      'PED = (%ΔQ) / (%ΔP)',
      'Example: a 10 percent price rise that cuts quantity by 5 percent gives an elasticity of -0.5.'
    ]
  },
  {
    id: 'm3',
    title: 'Unit 3: Costs',
    file: 'Unit 3 slides',
    text: [
      'Marginal Cost: the extra cost of producing one more unit of output in the short run.',
      'Sunk Cost: a cost that was already paid and is not counted in what is chosen next.',
      'MC = ΔTC / ΔQ',
      'Example: total cost rising from 400 to 430 for one more unit gives a marginal cost of 30.'
    ]
  }
]

const SYLLABUS = ['ECON 210 — Principles of Microeconomics', '', 'Grading', 'Homework 30%', 'Midterm exam 30%', 'Final exam 40%'].join('\n')

function saveCourse(snapshots: TreeStore): void {
  const tree: CourseTree = {
    version: 1,
    sourceId: 'd2l',
    courseName: 'ECON 210',
    courseUrl: 'https://lms.test/courses/210',
    readAt: NOW,
    nodes: [
      { id: 'file:syllabus', parentId: null, kind: 'file', title: 'Course syllabus', order: 0, readable: true },
      ...UNITS.flatMap((u, i) => [
        { id: u.id, parentId: null, kind: 'module' as const, title: u.title, order: i + 1, readable: false },
        { id: `file:${u.id}`, parentId: u.id, kind: 'file' as const, title: u.file, order: 0, readable: true }
      ])
    ]
  }
  snapshots.saveTree(tree)
  snapshots.saveItem('ECON 210', { nodeId: 'file:syllabus', doc: { text: SYLLABUS, quality: 'text', kind: 'pdf', byteLength: SYLLABUS.length } })
  for (const u of UNITS) {
    const text = ['--- Page 1 ---', ...u.text].join('\n')
    snapshots.saveItem('ECON 210', { nodeId: `file:${u.id}`, doc: { text, quality: 'text', kind: 'pdf', byteLength: text.length } })
  }
}

const item = (p: Partial<ExamChecklistItem> & Pick<ExamChecklistItem, 'id' | 'title'>): ExamChecklistItem => ({ course: 'ECON 210', itemType: 'Assignment', bucket: 'task', status: 'pending', ...p })

async function serviceCases(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const model = new CourseModel(dir)
  const snapshots = model.tree
  saveCourse(snapshots)
  let now = NOW
  let items: ExamChecklistItem[] = [
    item({ id: 'i1', title: 'Midterm exam', dueAt: localAt(NOW + 10 * DAY) }),
    item({ id: 'i2', title: 'Problem Set 3', dueAt: localAt(NOW + 2 * DAY) }),
    item({ id: 'i3', title: 'Sketchbook check', course: 'ART 100', dueAt: localAt(NOW + 3 * DAY) })
  ]
  const sheets = join(dir, 'sheets')
  const make = (): StudyService => new StudyService({ baseDir: dir, model, checklist: () => items, sheetsDir: (course) => join(sheets, course), now: () => now, renderPdf: async () => null })
  const study = make()
  const brain = model.concepts
  const brainFile = (course: string): string => join(dir, 'course-model', courseKeyOf(course), 'model.json')

  // ── exams and the plan ──────────────────────────────────────────────────────────────────────
  const first = await study.overview()
  assert.equal(first.today, '2031-03-03')
  assert.deepEqual(first.courses, ['ART 100', 'ECON 210'])
  assert.equal(first.exams.length, 1, 'homework is not an exam')
  const exam = first.exams[0]
  assert.deepEqual([exam.course, exam.title, exam.kind, exam.source, exam.daysLeft], ['ECON 210', 'Midterm exam', 'exam', 'checklist', 10])
  assert.equal(exam.weight, 0.3, 'the weight is the syllabus row of the same name')
  assert.ok(exam.plan && exam.plan.blocks.length > 0 && exam.plan.totalMinutes > 0 && exam.plan.doneMinutes === 0)
  // The saved course was distilled before the plan was made: the plan names the course's own units
  const planned = new Set(exam.plan!.blocks.flatMap((b) => b.topics))
  for (const u of UNITS) assert.ok(planned.has(u.title), `the plan names "${u.title}"`)
  assert.ok(exam.plan!.blocks.every((b) => b.day >= first.today && b.day <= exam.at.slice(0, 10)))
  assert.ok(existsSync(brainFile('ECON 210')))
  assert.ok(!existsSync(brainFile('ART 100')), 'a course the app never read gets no file')

  const block = exam.plan!.blocks[0]
  const marked = await study.markBlock(exam.id, block.id, true)
  assert.equal(marked.exams[0].plan!.doneMinutes, block.minutes)
  assert.equal(marked.exams[0].plan!.blocks.find((b) => b.id === block.id)!.done, true)
  // Kept on disk: another start of the app sees the same plan and the same mark
  const again = await make().overview()
  assert.deepEqual(again.exams[0].plan!.blocks, marked.exams[0].plan!.blocks)

  // Minutes a day stay inside their limits; a plan already begun keeps what was done
  assert.equal((await study.setDailyMinutes(1000)).dailyMinutes, STUDY_DAILY_MINUTES_MAX)
  assert.equal((await study.setDailyMinutes(Number.NaN)).dailyMinutes, 60)
  const fewer = await study.setDailyMinutes(7)
  assert.equal(fewer.dailyMinutes, STUDY_DAILY_MINUTES_MIN)
  assert.equal(fewer.exams[0].plan!.blocks.find((b) => b.id === block.id)!.done, true)
  await study.setDailyMinutes(60)

  // An exam the student adds, and "not an exam"
  const bad = await study.addExam({ course: 'ECON 210', title: 'Old quiz', at: localAt(NOW - DAY) })
  assert.ok(bad.error && bad.exams.length === 1)
  assert.ok((await study.addExam({ course: '', title: 'Nameless', at: localAt(NOW + 5 * DAY) })).error)
  const added = await study.addExam({ course: 'ART 100', title: 'Portfolio review', at: localAt(NOW + 5 * DAY), weightPercent: 25 })
  assert.equal(added.error, undefined)
  const manual = added.exams.find((e) => e.source === 'manual')!
  assert.deepEqual([manual.course, manual.title, manual.weight, manual.daysLeft], ['ART 100', 'Portfolio review', 0.25, 5])
  assert.ok(manual.plan && manual.plan.blocks.length > 0, 'planned with the exam itself as its topic')
  assert.equal(added.exams[0].id, manual.id, 'soonest first')
  assert.equal((await study.dismissExam(manual.id)).exams.length, 1)
  const dismissed = await study.dismissExam(exam.id)
  assert.equal(dismissed.exams.length, 0)
  assert.equal((await study.overview()).exams.length, 0, 'a dismissed exam does not come back with the next look')
  // …until the student adds it back by hand
  const back = await study.addExam({ course: 'ECON 210', title: 'Midterm exam', at: localAt(NOW + 10 * DAY) })
  assert.equal(back.exams.length, 1)
  const midterm = back.exams[0]

  // ── the course, a session, answers ──────────────────────────────────────────────────────────
  const course = await study.course('econ 210')
  assert.equal(course.course, 'ECON 210')
  assert.ok(course.ready && course.sourcesRead >= 3)
  assert.deepEqual(course.topics.map((t) => t.title).filter((t) => UNITS.some((u) => u.title === t)), UNITS.map((u) => u.title), 'never studied: course order')
  assert.equal(course.summary.unseen, course.topics.length)
  assert.equal((await study.course('ART 100')).ready, false)

  const session = await study.session({ course: 'ECON 210', examId: midterm.id })
  assert.ok(session.cards.length > 0)
  for (const c of session.cards) {
    assert.ok(c.sources.length > 0 && c.sources.every((s) => s.trim()), 'every card says where it comes from')
    assert.ok(c.entryId && c.topicTitle && c.front.trim())
    assert.equal(c.starred, false)
  }
  const topicId = session.cards[0].topicId
  const levelOf = (v: { topics: Array<{ id: string; level: string }> }): string => v.topics.find((t) => t.id === topicId)!.level
  // Three right answers on one topic in one sitting are one look at it, not three
  assert.equal(levelOf(await study.answer({ course: 'ECON 210', topicId, recalls: ['good', 'good', 'easy'] })), 'shaky')
  assert.equal(levelOf(await study.answer({ course: 'ECON 210', topicId, recalls: [] })), 'shaky', 'no answer moves nothing')
  now += 3 * DAY
  assert.equal(levelOf(await study.answer({ course: 'ECON 210', topicId, recalls: ['good'] })), 'solid', 'right again on a later day')
  // The weakest answer of a sitting is the one that counts
  now += DAY
  assert.equal(levelOf(await study.answer({ course: 'ECON 210', topicId, recalls: ['easy', 'again', 'good'] })), 'shaky')
  now = NOW

  const longer = await study.adapt({ course: 'ECON 210', adaptation: 'longer' })
  assert.ok(longer.sessionMinutes > course.sessionMinutes)
  const simpler = await study.adapt({ course: 'ECON 210', adaptation: 'simpler' })
  assert.equal(simpler.simpler, true)
  assert.equal((await study.session({ course: 'ECON 210' })).depth, 'plain')
  await study.adapt({ course: 'ECON 210', adaptation: 'reset' })

  // A star is kept and shown on the card (the same session asked for again is the same cards)
  const before = await study.session({ course: 'ECON 210', minutes: 90 })
  const starId = before.cards[0].entryId
  assert.deepEqual(await study.star({ course: 'ECON 210', entryId: starId, starred: true }), { starred: true })
  assert.deepEqual(await study.star({ course: 'ECON 210', entryId: 'no-such-entry', starred: true }), { starred: false })
  const after = await study.session({ course: 'ECON 210', minutes: 90 })
  assert.deepEqual(after.cards.map((c) => c.id), before.cards.map((c) => c.id))
  assert.deepEqual(after.cards.filter((c) => c.starred).map((c) => c.entryId).filter((id) => id !== starId), [])
  assert.equal(after.cards[0].starred, true)
  assert.equal(brain.load('ECON 210')!.entries.find((e) => e.id === starId)!.starred, true)

  // ── notes, the guide, the cheat sheet ───────────────────────────────────────────────────────
  const noted = await study.saveNote({ course: 'ECON 210', title: 'From the review', body: 'Always state the sign of the elasticity.', topicId: 'm2', useInAssignments: true })
  assert.equal(noted.notes.length, 1)
  const note = noted.notes[0]
  assert.deepEqual([note.topicId, note.topicTitle, note.useInAssignments], ['m2', 'Unit 2: Elasticity', true])
  assert.equal((await study.saveNote({ course: 'ECON 210', title: 'Empty', body: '   ', useInAssignments: true })).notes.length, 1, 'a note with nothing in it is not kept')
  const whole = await study.saveNote({ course: 'ECON 210', title: '', body: 'Graphs need labelled axes.', topicId: '*', useInAssignments: true })
  assert.deepEqual([whole.notes[1].topicId, whole.notes[1].topicTitle, whole.notes[1].title], ['*', '', 'Graphs need labelled axes.'])
  // What Automate would send with an assignment of this course (portal/study/study-grounding.ts)
  const sent = studyNotesFor(brain.load('ECON 210'), { title: 'Problem Set 3', instructions: 'Compute the price elasticity of demand and state its sign.' })!
  assert.ok(sent.text.includes('Always state the sign') && sent.text.includes('Graphs need labelled axes.'))
  const edited = await study.saveNote({ course: 'ECON 210', id: note.id, title: note.title, body: note.body, topicId: note.topicId, useInAssignments: false })
  assert.deepEqual([edited.notes.length, edited.notes.find((n) => n.id === note.id)!.useInAssignments], [2, false])
  assert.ok(!studyNotesFor(brain.load('ECON 210'), { title: 'Problem Set 3', instructions: 'Compute the price elasticity of demand and state its sign.' })!.text.includes('Always state the sign'), 'a study-only note stays in Study')

  const guide = await study.guide({ course: 'ECON 210', examId: midterm.id })
  assert.ok(guide.title.includes('Midterm exam') && guide.sections.length >= 3)
  assert.ok(guide.sections.some((s) => s.lines.some((l) => l.note && l.text.includes('Always state the sign'))), 'the note leads its unit')
  assert.ok(guide.sections.every((s) => s.lines.every((l) => l.note || /^\[\d+/.test(l.tag))), 'every line of the course names its source')
  assert.ok(guide.sources.length >= 3)

  const files = await study.exportSheet({ course: 'ECON 210', examId: midterm.id })
  assert.equal(files.ok, true)
  assert.ok(files.docxPath && files.docxPath.startsWith(join(sheets, 'ECON 210')) && existsSync(files.docxPath), 'the Word file is written when no PDF can be printed')
  assert.equal(files.pdfPath, undefined)
  assert.equal(files.pages, undefined, 'no page count is claimed for a file that was not printed')
  const second = await study.exportSheet({ course: 'ECON 210', examId: midterm.id })
  assert.ok(second.docxPath && second.docxPath !== files.docxPath)
  assert.equal(readdirSync(join(sheets, 'ECON 210')).length, 2)
  const none = await study.exportSheet({ course: 'ART 100' })
  assert.ok(!none.ok && none.error)

  assert.equal((await study.deleteNote({ course: 'ECON 210', id: note.id })).notes.length, 1)

  // ── a sweep that changes the list ───────────────────────────────────────────────────────────
  items = [...items, item({ id: 'i4', title: 'Final exam', dueAt: localAt(NOW + 40 * DAY) })]
  const later = await study.overview()
  assert.deepEqual(later.exams.map((e) => e.title), ['Midterm exam', 'Final exam'])
  assert.equal(later.exams[1].weight, 0.4)
  // A timeline file that is gone, or is not one, is an empty one and not a crash
  const file = new StudyTimelineStore(dir).filePath()
  rmSync(file, { force: true })
  assert.equal((await make().overview()).exams.length, 2)
  writeFileSync(file, '{"version": 1, "exams": [')
  assert.equal((await make().overview()).exams.length, 2)
  writeFileSync(file, JSON.stringify({ version: 1, exams: 'none' }))
  assert.equal((await make().overview()).exams.length, 2)
}

/** Requests that arrive together (the app's shell and the Study tab both ask when the tab opens). */
async function togetherCases(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const model = new CourseModel(dir)
  const snapshots = model.tree
  const reads = { itemReads: 0 }
  const realLoadItem = model.tree.loadItem.bind(model.tree)
  model.tree.loadItem = (...args) => {
    reads.itemReads += 1
    return realLoadItem(...args)
  }
  saveCourse(snapshots)
  const items: ExamChecklistItem[] = [item({ id: 'i1', title: 'Midterm exam', dueAt: localAt(NOW + 10 * DAY) })]
  const make = (): StudyService => new StudyService({ baseDir: dir, model, checklist: () => items, sheetsDir: (course) => join(dir, 'sheets', course), now: () => NOW, renderPdf: async () => null })

  // Two askers of one course share one look through its saved material
  await make().course('ECON 210')
  const alone = reads.itemReads
  assert.ok(alone > 0)
  const study = make()
  reads.itemReads = 0
  const [a, b] = await Promise.all([study.course('ECON 210'), study.course('ECON 210')])
  assert.equal(reads.itemReads, alone, 'the course was looked through once, not twice')
  assert.deepEqual(a.topics, b.topics)
  await study.course('ECON 210')
  assert.equal(reads.itemReads, alone, 'and not again a moment later')

  // A change made while the list is being brought up to date is not saved over by it
  const exam = (await study.overview()).exams[0]
  const block = exam.plan!.blocks[0]
  const fresh = make()
  await Promise.all([fresh.markBlock(exam.id, block.id, true), fresh.overview(), fresh.overview()])
  assert.equal((await fresh.overview()).exams[0].plan!.blocks.find((x) => x.id === block.id)!.done, true, 'the mark outlives an overview asked for at the same time')
  await Promise.all([fresh.overview(), fresh.addExam({ course: 'ECON 210', title: 'Quiz 4', at: localAt(NOW + 6 * DAY) }), fresh.overview()])
  assert.deepEqual((await fresh.overview()).exams.map((e) => e.title).sort(), ['Midterm exam', 'Quiz 4'])

  // "Not an exam" for something that never was one is not remembered
  await fresh.dismissExam('never-shown')
  const kept = JSON.parse(readFileSync(new StudyTimelineStore(dir).filePath(), 'utf8')) as { dismissed: string[] }
  assert.deepEqual(kept.dismissed, [])

  // The course read again by Automate (a new unit) shows in Study at once, not ten minutes later
  const tree = snapshots.loadTree('ECON 210')!
  snapshots.saveTree({
    ...tree,
    readAt: NOW + 60_000,
    nodes: [...tree.nodes, { id: 'm4', parentId: null, kind: 'module', title: 'Unit 4: Market Structures', order: 9, readable: false }, { id: 'file:m4', parentId: 'm4', kind: 'file', title: 'Unit 4 slides', order: 0, readable: true }]
  })
  const text = ['--- Page 1 ---', 'Monopoly: a market with one seller of a good that has no close substitute.', 'Oligopoly: a market with a few sellers, each watching what the others charge.'].join('\n')
  snapshots.saveItem('ECON 210', { nodeId: 'file:m4', doc: { text, quality: 'text', kind: 'pdf', byteLength: text.length } })
  assert.ok((await study.course('ECON 210')).topics.some((t) => t.title === 'Unit 4: Market Structures'))
}

/** Answers waiting to be sent from the session screen (src/autofill/tabs/study/pending-answers.ts). */
async function pendingCases(): Promise<void> {
  const pending = new PendingAnswers()
  const sent: string[][] = []
  const ok = async (recalls: string[]): Promise<void> => void sent.push(recalls)
  const broken = async (): Promise<void> => {
    throw new Error('the app did not answer')
  }
  pending.add('m1', 'good')
  pending.add('m1', 'again')
  pending.add('m2', 'easy')
  assert.deepEqual(pending.topics(), ['m1', 'm2'])
  // An answer that could not be sent is still there, and goes first with what came after it
  assert.equal(await pending.send('m1', broken), false)
  pending.add('m1', 'hard')
  assert.equal(await pending.send('m1', ok), true)
  assert.deepEqual(sent, [['good', 'again', 'hard']])
  assert.deepEqual(pending.topics(), ['m2'])
  // Nothing is sent twice, and a topic with nothing waiting sends nothing
  assert.equal(await pending.send('m1', ok), true)
  assert.equal(sent.length, 1)
  const both = await Promise.all([pending.send('m2', ok), pending.send('m2', ok)])
  assert.deepEqual([both, sent.length], [[true, true], 2])
  pending.add('m3', 'good')
  assert.deepEqual(pending.takeAll(), [{ topicId: 'm3', recalls: ['good'] }])
  assert.deepEqual(pending.topics(), [])
}

/** What the window sends is checked before the service sees it (electron/ipc/study-handlers.ts). */
function bridgeCases(): void {
  const calls: Array<[string, unknown[]]> = []
  const fake = new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => (calls.push([name, args]), name) }) as unknown as StudyService
  const handlers = studyRequestHandlers(fake)
  const last = (): [string, unknown[]] => calls[calls.length - 1]
  assert.deepEqual(Object.keys(handlers).sort(), Object.values(STUDY_CHANNELS).sort(), 'every channel is answered, and nothing else')

  handlers[STUDY_CHANNELS.ANSWER]({ course: 'x'.repeat(5000), topicId: 7, recalls: ['good', 'perfect', 3, 'again'] })
  assert.deepEqual(last(), ['answer', [{ course: 'x'.repeat(200), topicId: '', recalls: ['good', 'again'] }]])
  handlers[STUDY_CHANNELS.ANSWER](null)
  assert.deepEqual(last(), ['answer', [{ course: '', topicId: '', recalls: [] }]])
  handlers[STUDY_CHANNELS.ANSWER]({ recalls: Array.from({ length: 5000 }, () => 'easy') })
  assert.equal((last()[1][0] as { recalls: string[] }).recalls.length, 200)
  handlers[STUDY_CHANNELS.ANSWER]({ recalls: 'good' })
  assert.deepEqual((last()[1][0] as { recalls: string[] }).recalls, [])

  handlers[STUDY_CHANNELS.ADAPT]({ course: 'ECON 210', adaptation: 'forget-everything' })
  assert.deepEqual(last(), ['course', ['ECON 210']], 'a change the app does not know changes nothing')
  handlers[STUDY_CHANNELS.ADAPT]({ course: 'ECON 210', adaptation: 'simpler' })
  assert.deepEqual(last(), ['adapt', [{ course: 'ECON 210', adaptation: 'simpler' }]])

  handlers[STUDY_CHANNELS.MARK_BLOCK]('exam', ['block'], 'yes')
  assert.deepEqual(last(), ['markBlock', ['exam', '', false]])
  handlers[STUDY_CHANNELS.SET_DAILY_MINUTES]('90')
  assert.deepEqual(last(), ['setDailyMinutes', [60]])
  handlers[STUDY_CHANNELS.SET_DAILY_MINUTES](Number.POSITIVE_INFINITY)
  assert.deepEqual(last(), ['setDailyMinutes', [60]])
  handlers[STUDY_CHANNELS.ADD_EXAM]('an exam')
  assert.deepEqual(last(), ['addExam', [{ course: '', title: '', at: '' }]])
  handlers[STUDY_CHANNELS.ADD_EXAM]({ course: ' ECON 210 ', title: 'Quiz', at: '2031-03-09T09:00', weightPercent: '25' })
  assert.deepEqual(last(), ['addExam', [{ course: 'ECON 210', title: 'Quiz', at: '2031-03-09T09:00' }]])
  handlers[STUDY_CHANNELS.SAVE_NOTE]({ course: 'ECON 210', title: {}, body: 'b'.repeat(9000), useInAssignments: false })
  const note = last()[1][0] as { title: string; body: string; useInAssignments: boolean }
  assert.deepEqual([note.title, note.body.length, note.useInAssignments], ['', 4000, false])
  handlers[STUDY_CHANNELS.STAR]({ course: 'ECON 210', entryId: 'e1', starred: 'true' })
  assert.deepEqual(last(), ['star', [{ course: 'ECON 210', entryId: 'e1', starred: false }]])
  handlers[STUDY_CHANNELS.SESSION]({ course: 'ECON 210', examId: 12, minutes: Number.NaN })
  assert.deepEqual(last(), ['session', [{ course: 'ECON 210' }]])
}

export const suite: TestSuite = {
  name: 'study service (S5: exams and plans, course, session, answers, guide, cheat sheet, notes — local only)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'af-study-service-'))
    try {
      ctx.step?.('service')
      await serviceCases(join(dir, 'one'))
      ctx.step?.('requests at the same time')
      await togetherCases(join(dir, 'two'))
      ctx.step?.('bridge input')
      bridgeCases()
      ctx.step?.('answers waiting to be sent')
      await pendingCases()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
