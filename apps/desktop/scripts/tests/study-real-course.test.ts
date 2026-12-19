/**
 * Study on a course shaped like a real one (the owner's real-course check, 2026-12-17), with a
 * made-up course. What that check found, each kept fixed here:
 *  - a course the app read that the last sweep did not cover was invisible to Study: not in its
 *    list, and its dated quizzes never found (the sweep had covered one homework site only);
 *  - a grading row ("Weekly quizzes 20%") was split among the two quizzes left, not the ten;
 *  - two quizzes the course closes at the same minute got two plans over the same topics;
 *  - the Course Brain was built from what is not material: discussion prompts, a unit's welcome,
 *    a group roster, the syllabus, an activity's handout, "Access the slides here" link lines;
 *  - PDF lines were read as statements: a wrapped definition was cut in two, a bibliography line
 *    ("Chicago: University of Chicago Press.") and a book title became definitions, a footnote a
 *    heading, "Examples are …" a worked example, and `[[page N]]` marks were not page numbers.
 * Local only: temp folders, no window, no network, no model.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TreeStore } from '../../electron/services/autofill/portal/course-model/tree-store'
import { pageMark, type CourseNode, type CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { distillSourceDeterministic, statementsOf } from '../../electron/services/autofill/portal/course-model/concept-distill'
import { isTeachingDocument } from '../../electron/services/autofill/portal/course-model/concept-store'
import { hasDefinitionWords } from '../../electron/services/autofill/portal/study/knowledge-statements'
import { courseDataItems } from '../../electron/services/autofill/portal/study/study-courses'
import { detectExams, type ExamChecklistItem } from '../../electron/services/autofill/portal/study/study-planner'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import { studyPromptOf } from '../../src/autofill/study-words'
import type { TestSuite } from './suites'

/** Monday 2031-03-03, 09:00 local. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000
const iso = (ms: number): string => new Date(ms).toISOString()
/** Tomorrow 23:59 local: two quizzes close then. */
const TOMORROW_CLOSE = new Date(2031, 2, 4, 23, 59).getTime()

const node = (n: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode => ({ parentId: null, order: 0, readable: n.kind === 'file' || n.kind === 'link', ...n })

function historyTree(): CourseTree {
  const quizzes: CourseNode[] = []
  for (let w = 1; w <= 10; w++) {
    const due = w <= 8 ? NOW - (9 - w) * 7 * DAY : TOMORROW_CLOSE
    quizzes.push(node({ id: `quiz:${w}`, parentId: 'module:quizzes', kind: 'quiz', title: `Week ${w}: Quiz`, order: w, dueAt: iso(due) }))
  }
  return {
    version: 1,
    sourceId: 'd2l',
    courseName: 'HIST 210',
    courseUrl: 'https://lms.test/courses/210',
    readAt: NOW - 3 * DAY,
    nodes: [
      node({ id: 'module:1', kind: 'module', title: 'Week 1: Revolutions', description: 'Welcome to Week 1! This week we will get to know each other and the course, so post early and often.' }),
      node({ id: 'module:2', kind: 'module', title: 'Week 2 Reflection & Replies', order: 1, description: 'GROUP 1: Avery Q., Blake R., Casey S., Devon T., Emery U. GROUP 2: Finley V., Gray W., Harper X.' }),
      node({ id: 'module:syl', kind: 'module', title: 'Syllabus', order: 2 }),
      node({ id: 'module:quizzes', kind: 'module', title: 'Quizzes', order: 3 }),
      node({ id: 'file:reading', parentId: 'module:1', kind: 'file', title: 'Hobsbawm — The Age of Revolution', fileName: 'age-of-revolution.pdf' }),
      node({ id: 'file:lesson', parentId: 'module:1', kind: 'file', title: 'Week 1: Lecture Video and Slides', fileName: 'Week 1 lesson.html', order: 1 }),
      node({ id: 'file:handout', parentId: 'module:1', kind: 'file', title: 'Final Essay Instructions', fileName: 'Final Essay Instructions.pdf', order: 2 }),
      node({ id: 'file:syllabus', parentId: 'module:syl', kind: 'file', title: 'HIST 210 Course Syllabus', fileName: 'syllabus.docx' }),
      node({ id: 'discussion:1', parentId: 'module:1', kind: 'discussion', title: 'Revolution debate', order: 3, dueAt: iso(NOW - 40 * DAY), description: 'Answer the question of the week: which revolution changed daily life the most, and why? Reply to two classmates.' }),
      node({ id: 'assignment:essay', parentId: 'module:1', kind: 'assignment', title: 'Final Essay', order: 4, dueAt: iso(NOW - DAY), description: 'Write a 2000-word essay on the causes of the revolutions of 1848, citing at least three course readings.' }),
      ...quizzes,
      node({ id: 'quiz:hidden', parentId: 'module:quizzes', kind: 'quiz', title: 'Week 11: Quiz', order: 11, dueAt: iso(NOW + 3 * DAY), hidden: true })
    ]
  }
}

const READING = [
  pageMark(3),
  'The dual revolution, in Hobsbawm’s phrase, is the joint',
  'transformation of politics by the French Revolution and of',
  'production by the British industrial revolution.',
  'Dual Revolution: the joint transformation of politics in France and of production in Britain',
  'between 1789 and 1848, which together made the modern world.',
  'Chicago: University of Chicago Press.',
  'Further Reading: The Age of Capital in Europe and America.',
  '4 Some historians argue that the dates are a convenience rather than a turning point.',
  'Examples are the spinning jenny and the steam engine, which changed how cloth was made.',
  pageMark(4),
  'Bourgeoisie: the class that owned the means of production and gained political power after 1830.'
].join('\n')

const LESSON = ['Lesson Page', 'Week 1: Revolutions', 'This week we read Hobsbawm on the dual revolution and how it shaped the century.', 'Access the slides here: Week 1 slides', 'Access the lecture video here: Week 1 lecture'].join('\n')

const SYLLABUS = ['HIST 210 Course Syllabus', 'Grading', 'Weekly quizzes 20%', 'Midterm exam 30%', 'Final essay 50%', 'Course Learning Outcome: Explain the causes of the revolutions of 1789 and 1848.'].join('\n')

function saveHistory(snapshots: TreeStore): void {
  snapshots.saveTree(historyTree())
  const doc = (text: string, kind: 'pdf' | 'html' | 'docx', links?: Array<{ text: string; href: string }>) => ({ text, quality: 'text' as const, kind, byteLength: text.length, ...(links ? { links } : {}) })
  snapshots.saveItem('HIST 210', { nodeId: 'file:reading', readAt: NOW - 3 * DAY, doc: doc(READING, 'pdf') })
  snapshots.saveItem('HIST 210', {
    nodeId: 'file:lesson',
    readAt: NOW - 3 * DAY,
    doc: doc(LESSON, 'html', [
      { text: 'Week 1 slides', href: 'https://lms.test/slides/1' },
      { text: 'Week 1 lecture', href: 'https://video.test/1' }
    ])
  })
  snapshots.saveItem('HIST 210', { nodeId: 'file:handout', readAt: NOW - 3 * DAY, doc: doc('Final Essay Instructions: write 2000 words on 1848, with a thesis, three course readings and a bibliography.', 'pdf') })
  snapshots.saveItem('HIST 210', { nodeId: 'file:syllabus', readAt: NOW - 3 * DAY, doc: doc(SYLLABUS, 'docx') })
  // A course the checklist covers: its own data is left to the checklist (its sweep knew what was done)
  snapshots.saveTree({
    version: 1,
    sourceId: 'webassign',
    courseName: 'MATH 101',
    courseUrl: 'https://hw.test/math101',
    readAt: NOW - DAY,
    nodes: [node({ id: 'quiz:m1', kind: 'quiz', title: 'Chapter 4 Quiz', dueAt: iso(NOW + DAY) })]
  })
}

const CHECKLIST: ExamChecklistItem[] = [{ id: 'pm_1_1', title: 'Homework 7', course: 'MATH 101', itemType: 'Assignment', dueAt: '2031-03-06T23:59', bucket: 'task', status: 'pending' }]

async function studyCases(dir: string): Promise<void> {
  const model = new CourseModel(dir)
  const snapshots = model.tree
  saveHistory(snapshots)

  // The course data's own rule: dated, ahead, not hidden; a covered course is left to the checklist
  const listed = courseDataItems(snapshots.listTrees(), CHECKLIST, NOW)
  assert.deepEqual(listed.map((i) => i.courseDataId).sort(), ['quiz:10', 'quiz:9'], 'the two quizzes ahead, not the hidden one, not the covered course')
  assert.ok(listed.every((i) => i.dueAt === '2031-03-04T23:59' && i.course === 'HIST 210'), 'local due time, the course’s own name')

  // Stale entries an older Course Brain made from a discussion's prompt leave on the next read
  const knowledge = model.concepts
  await knowledge.indexSource('HIST 210', { sourceId: 'discussion:1', title: 'Revolution debate', text: 'Answer the question of the week: which revolution changed daily life the most, and why?', unitId: 'module:1', unitTitle: 'Week 1: Revolutions' })

  // A star the student set is theirs: neither a newer distiller nor a source leaving the index takes it
  await knowledge.indexSource('HIST 210', { sourceId: 'discussion:old', title: 'Old prompt', text: 'Industrial Revolution: the change from making goods by hand to making them by machine in factories.', unitId: 'module:1', unitTitle: 'Week 1: Revolutions' })
  const starredId = knowledge.load('HIST 210')!.entries.find((e) => e.title === 'Industrial Revolution')!.id
  knowledge.toggleStar('HIST 210', starredId, true)
  knowledge.upsertStudentNote('HIST 210', { title: 'Mine', body: 'Hobsbawm dates the dual revolution 1789–1848.', unitId: 'module:1', unitTitle: 'Week 1: Revolutions' })
  await knowledge.indexSource('HIST 210', { sourceId: 'file:reading', title: 'Hobsbawm — The Age of Revolution', text: 'Dual Revolution: the joint transformation of politics and production that made the modern world.\nIndustrial Revolution: the change from making goods by hand to making them by machine in factories.', unitId: 'module:1', unitTitle: 'Week 1: Revolutions' })
  knowledge.toggleStar('HIST 210', knowledge.load('HIST 210')!.entries.find((e) => e.title === 'Dual Revolution')!.id, true)

  const study = new StudyService({ baseDir: dir, model, checklist: () => CHECKLIST, sheetsDir: (c) => join(dir, 'sheets', c), now: () => NOW, renderPdf: async () => null })
  const overview = await study.overview()
  assert.deepEqual(overview.courses, ['HIST 210', 'MATH 101'], 'a course the app read is in Study’s list without being on the checklist')
  const hist = overview.exams.filter((e) => e.course === 'HIST 210')
  assert.equal(hist.length, 1, `one sitting for the two quizzes closing together: ${JSON.stringify(overview.exams.map((e) => e.title))}`)
  const sitting = hist[0]
  assert.equal(sitting.title, 'Week 9: Quiz + Week 10: Quiz')
  assert.equal(sitting.source, 'course')
  assert.equal(sitting.kind, 'quiz')
  assert.equal(sitting.daysLeft, 1)
  assert.equal(sitting.weight, 0.04, 'the 20% row shared over the ten weekly quizzes, two of them in this sitting')
  assert.ok(sitting.plan && sitting.plan.blocks.length > 0, 'a plan')
  assert.ok(!overview.exams.some((e) => e.course === 'MATH 101'), 'nothing from the covered course’s own data')
  const prompt = studyPromptOf(overview)
  assert.ok(prompt && prompt.text.startsWith('Week 9: Quiz + Week 10: Quiz (HIST 210) is tomorrow.'), `Automate’s one line: ${prompt?.text}`)

  // The Course Brain: only the course's teaching documents
  const index = knowledge.load('HIST 210')!
  assert.deepEqual(Object.keys(index.sources).sort(), ['file:lesson', 'file:reading'], 'no prompt, welcome, roster, syllabus or handout; the old prompt source pruned')
  assert.ok(index.entries.find((e) => e.id === starredId)?.starred, 'a starred entry stays when its source leaves the index')
  assert.ok(index.entries.find((e) => e.title === 'Dual Revolution')?.starred, 'a starred entry stays starred when its source is distilled again')
  assert.equal(index.studentNotes.length, 1, 'the student’s note stays')
  const text = JSON.stringify(index.entries)
  for (const junk of ['GROUP 1', 'Welcome to Week 1', 'question of the week', 'Course Learning Outcome', '2000 words', 'Access the slides', 'Chicago', 'Further Reading']) assert.ok(!text.includes(junk), `"${junk}" is not course knowledge`)
  const dual = index.entries.find((e) => e.kind === 'definition' && e.title === 'Dual Revolution')
  assert.ok(dual && dual.summary.endsWith('which together made the modern world.') && dual.summary.includes('between 1789 and 1848'), `a wrapped definition is read whole: ${dual?.summary}`)
  assert.ok(dual!.citations.some((c) => c.page === 3), 'the app’s own page marks give page numbers')
  assert.equal(index.entries.find((e) => e.title === 'Bourgeoisie')?.citations[0].page, 4)
  assert.ok(!index.entries.some((e) => e.kind === 'worked-example'), '"Examples are …" is not a worked example')
  assert.ok(!index.entries.some((e) => e.kind === 'concept' && /historians argue/.test(e.title)), 'a footnote is not a heading')

  const course = await study.course('HIST 210')
  assert.deepEqual(
    course.topics.map((t) => t.title),
    ['Week 1: Revolutions'],
    'topics are the units that teach, not the roster unit or the syllabus'
  )
  const guide = await study.guide({ course: 'HIST 210', examId: sitting.id })
  assert.ok(guide.sections.length > 0 && guide.sections.every((s) => s.lines.every((l) => !/Access the|GROUP \d/.test(`${l.label} ${l.text}`))), 'the cheat sheet holds what the course teaches')

  // "Not an exam" on the sitting keeps both quizzes away
  const after = await study.dismissExam(sitting.id)
  assert.ok(!after.exams.some((e) => e.course === 'HIST 210'), 'dismissed sitting stays dismissed')
}

function sittingCases(): void {
  const at = '2031-03-06T23:59'
  const quiz = (id: string, course: string, title: string): ExamChecklistItem => ({ id, title, course, itemType: 'Quiz', dueAt: at, bucket: 'task', status: 'pending' })
  const items = [quiz('a', 'ECON 1', 'Quiz 10'), quiz('b', 'ECON 1', 'Quiz 9'), quiz('c', 'BIO 2', 'Quiz 9')]
  const found = detectExams({ items, nowMs: NOW })
  const econ = found.find((e) => e.course === 'ECON 1')!
  assert.equal(econ.title, 'Quiz 9 + Quiz 10', 'parts in the course’s order')
  assert.deepEqual(econ.parts, ['checklist:econ-1:quiz-10', 'checklist:econ-1:quiz-9'])
  assert.equal(econ.id, 'checklist:econ-1:quiz-10', 'the smallest part id, whatever order they came in')
  assert.equal(detectExams({ items: [...items].reverse(), nowMs: NOW }).find((e) => e.course === 'ECON 1')!.id, econ.id, 'same id in any order')
  assert.ok(found.some((e) => e.course === 'BIO 2' && e.title === 'Quiz 9' && !e.parts), 'another course at the same minute is its own')
  // A part set aside before stays aside; a sitting set aside stays aside when a part leaves the list
  assert.deepEqual(detectExams({ items, dismissed: ['checklist:econ-1:quiz-9'], nowMs: NOW }).filter((e) => e.course === 'ECON 1').map((e) => e.title), ['Quiz 10'])
  assert.ok(!detectExams({ items: items.filter((i) => i.id !== 'a'), dismissed: econ.parts, nowMs: NOW }).some((e) => e.course === 'ECON 1'))
  // One part weighed by the syllabus, one not: the sitting keeps the weight it has
  const weighed = detectExams({ items: [quiz('d', 'ECON 1', 'Quiz 9'), quiz('e', 'ECON 1', 'Map test')], syllabi: { 'ECON 1': 'Grading\nQuizzes 10%\nEssays 90%' }, nowMs: NOW }).find((e) => e.course === 'ECON 1')!
  assert.equal(weighed.title, 'Map test + Quiz 9')
  assert.equal(weighed.weight, 0.1)
  assert.equal(weighed.weightFrom, 'Quizzes')
}

function statementCases(): void {
  assert.equal(hasDefinitionWords('需求曲线表示在每个价格下买方愿意购买的数量。'), true, 'writing with no spaces is counted by characters')
  assert.equal(hasDefinitionWords('University of Chicago Press.'), false)
  assert.deepEqual(statementsOf(['Equilibrium: the price at which', 'supply equals demand. Prices then', 'settle.', 'Next Heading']), ['Equilibrium: the price at which supply equals demand.', 'Prices then settle.', 'Next Heading'])
  assert.deepEqual(statementsOf(['a word broken over two lines is over-', 'come here.']), ['a word broken over two lines is overcome here.'])
  assert.deepEqual(statementsOf(['George F. DeMartino wrote it. Then it went on.']), ['George F. DeMartino wrote it.', 'Then it went on.'], 'not cut at an initial')
  // A link line teaches nothing; the line around it does
  const drafts = distillSourceDeterministic({ sourceId: 's', title: 'Lesson', text: LESSON, linkTexts: ['Week 1 slides', 'Week 1 lecture'] })
  assert.ok(!drafts.some((d) => /Access the/.test(`${d.title} ${d.summary}`)), JSON.stringify(drafts))
  const tree = historyTree()
  const byId = new Map(tree.nodes.map((n) => [n.id, n]))
  assert.deepEqual(
    tree.nodes.filter((n) => isTeachingDocument(n, tree.nodes)).map((n) => n.id),
    ['file:reading', 'file:lesson'],
    'documents only, not the syllabus or the Final Essay’s handout'
  )
  assert.equal(isTeachingDocument(byId.get('discussion:1')!, tree.nodes), false)
}

export const suite: TestSuite = {
  name: 'study on a real-shaped course (read courses, course-data exams, one sitting, teaching documents, whole statements)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'af-study-real-'))
    try {
      ctx.step?.('statements')
      statementCases()
      ctx.step?.('sittings')
      sittingCases()
      ctx.step?.('study')
      await studyCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
