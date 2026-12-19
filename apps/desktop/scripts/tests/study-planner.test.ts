/**
 * Exam Detector & Auto-Rebalancing Timeline (PLAN.md S2, portal/study/study-planner.ts): exam
 * detection from the checklist and the syllabus, weights from the grading scheme, plans counted
 * back from the exam, a heavier exam first, missed days moved onto the days left, the timeline
 * kept between sweeps. Invented courses; a temp folder for the store; zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addDays,
  agendaFor,
  datesOnLine,
  dayOf,
  daysBetween,
  detectExams,
  emptyTimeline,
  examsFromChecklist,
  examsFromSyllabus,
  gradingSchemeOf,
  manualExam,
  markBlock,
  minutesByDay,
  missedBlocks,
  planExam,
  planExams,
  planProgress,
  rebalancePlan,
  syncTimeline,
  weightFactor,
  withSyllabusWeights,
  DEFAULT_DAILY_MINUTES,
  MIN_BLOCK_MINUTES,
  REVIEW_AFTER_DAYS,
  type ExamChecklistItem,
  type StudyExam,
  type StudyPlan,
  type StudyTopic
} from '../../electron/services/autofill/portal/study/study-planner'
import { StudyTimelineStore } from '../../electron/services/autofill/portal/study/study-timeline-store'
import type { TestSuite } from './suites'

/** Monday 2031-03-03, 08:00 local. */
const NOW = new Date(2031, 2, 3, 8, 0).getTime()
const TODAY = '2031-03-03'

function item(p: Partial<ExamChecklistItem> & Pick<ExamChecklistItem, 'id' | 'title'>): ExamChecklistItem {
  return { course: 'BIO 110', itemType: 'Assignment', bucket: 'task', status: 'pending', ...p }
}

const SYLLABUS = [
  'BIO 110 — Cells to Systems',
  'Section 2.5 covers 40% of the lab manual.',
  '',
  'Grading',
  'Weekly quizzes ........ 20%',
  'Lab reports 25%',
  'Midterm exam',
  '20%',
  'Final exam: 30 %',
  'Participation 5%',
  'Total 100%',
  '',
  'Schedule',
  'Week 6 — Midterm exam, March 14 (in class)',
  'Week 15 — Final exam in the main hall on 5/9/2031',
  'Lab reports are due on Fridays (see the portal).'
].join('\n')

function dayCases(): void {
  assert.equal(dayOf(NOW), TODAY)
  assert.equal(addDays('2031-02-27', 3), '2031-03-02')
  assert.equal(addDays('2031-01-01', -1), '2030-12-31')
  assert.deepEqual(daysBetween('2031-03-30', '2031-04-01'), ['2031-03-30', '2031-03-31', '2031-04-01'])
  assert.deepEqual(daysBetween('2031-03-02', '2031-03-01'), [])

  const en = ['en-US']
  assert.deepEqual(datesOnLine('Exam on 2031-04-02 in room 4', NOW, en), ['2031-04-02'])
  assert.deepEqual(datesOnLine('Midterm exam, March 14 (in class)', NOW, en), ['2031-03-14'])
  assert.deepEqual(datesOnLine('Final: 9 May 2031, 09:00', NOW, en), ['2031-05-09'])
  assert.deepEqual(datesOnLine('Quiz 5/9 and quiz 5/23/31', NOW, en), ['2031-05-09', '2031-05-23'])
  assert.deepEqual(datesOnLine('Prüfung am 14.03.2031', NOW, ['de-DE']), ['2031-03-14'])
  assert.deepEqual(datesOnLine('Examen el 14 de marzo', NOW, ['es-ES']), ['2031-03-14'], 'month names come from the language’s own table')
  assert.deepEqual(datesOnLine('Klausur 9/5', NOW, ['de-DE']), ['2031-05-09'], 'numbers alone follow the language’s order')
  assert.deepEqual(datesOnLine('January 10 review', NOW, en), ['2032-01-10'], 'a day long gone by is next year’s')
  assert.deepEqual(datesOnLine('February 20 recap', NOW, en), ['2031-02-20'], 'a day up to a month back is still this year’s')
  assert.deepEqual(datesOnLine('See section 2.5 and pages 12/40; worth 20%', NOW, en), [], 'a section number and a page count are not dates')
  assert.deepEqual(datesOnLine('February 30', NOW, en), [], 'a day the month does not have')
}

function detectionCases(): void {
  const items: ExamChecklistItem[] = [
    item({ id: 'a', title: 'Chapter 4 Quiz', dueAt: '2031-03-07T23:59', handIn: ['quiz'], itemType: 'Quiz' }),
    item({ id: 'b', title: 'Midterm Exam', dueAt: '2031-03-14T10:00', workLane: 'student-only', itemType: 'Exam' }),
    item({ id: 'c', title: 'Lab Report 3', dueAt: '2031-03-08T23:59', handIn: ['file'] }),
    item({ id: 'd', title: 'Final Project Presentation', dueAt: '2031-05-02T23:59', workLane: 'copilot-prep', itemType: 'Presentation' }),
    item({ id: 'e', title: 'Unit test of your pipette (exam prep)', dueAt: '2031-03-09T23:59', handIn: ['text'] }),
    item({ id: 'f', title: 'Chapter 3 Quiz', dueAt: '2031-02-28T23:59', handIn: ['quiz'] }),
    item({ id: 'g', title: 'Chapter 5 Quiz', handIn: ['quiz'] }),
    item({ id: 'h', title: 'Chapter 2 Quiz', dueAt: '2031-03-20T23:59', handIn: ['quiz'], status: 'completed' }),
    item({ id: 'i', title: 'Reminder: exam room changed', dueAt: '2031-03-10T09:00', bucket: 'note' }),
    item({ id: 'j', title: 'Practice exam', dueAt: '2031-03-12T23:59' }),
    item({ id: 'k', title: 'Chapter 4 Quiz', dueAt: '2031-03-07T23:59', handIn: ['quiz'] })
  ]
  const found = examsFromChecklist(items, NOW)
  assert.deepEqual(found.map((e) => [e.title, e.kind, e.at]), [
    ['Chapter 4 Quiz', 'quiz', '2031-03-07T23:59'],
    ['Practice exam', 'exam', '2031-03-12T23:59'],
    ['Midterm Exam', 'exam', '2031-03-14T10:00']
  ])
  assert.ok(found.every((e) => e.source === 'checklist' && e.id.startsWith('checklist:bio-110:')), 'ids are made of the course and the title, not of this sweep’s numbering')
  assert.equal(found[0].itemId, 'a', 'listed twice: kept once')

  // The grading scheme, by its numbers alone
  const scheme = gradingSchemeOf(SYLLABUS)
  assert.deepEqual(scheme, [
    { label: 'Weekly quizzes', weight: 0.2 },
    { label: 'Lab reports', weight: 0.25 },
    { label: 'Midterm exam', weight: 0.2 },
    { label: 'Final exam', weight: 0.3 },
    { label: 'Participation', weight: 0.05 }
  ])
  assert.deepEqual(gradingSchemeOf('Read 40% of the book.\nAttendance was 85% last term.'), [], 'shares that do not make a whole are no scheme')
  assert.deepEqual(
    gradingSchemeOf('Evaluación\nExamen parcial 35%\nExamen final 45%\nTareas 20%').map((r) => r.weight),
    [0.35, 0.45, 0.2],
    'any language: only the numbers are read'
  )
  assert.deepEqual(gradingSchemeOf(''), [])

  // Weights: the row that shares the most words; a row several items answer is shared out
  const two = [...found, { ...found[0], id: 'checklist:bio-110:chapter-5-quiz', title: 'Chapter 5 Quiz' }]
  const weighted = withSyllabusWeights(two, scheme)
  const w = (title: string): StudyExam => weighted.find((e) => e.title === title)!
  assert.equal(w('Midterm Exam').weight, 0.2)
  assert.equal(w('Midterm Exam').weightFrom, 'Midterm exam')
  assert.equal(w('Chapter 4 Quiz').weight, 0.1, '"Weekly quizzes 20%" over the two quizzes listed')
  assert.equal(w('Chapter 4 Quiz').kind, 'quiz')
  assert.equal(w('Practice exam').weight, undefined, '"exam" stands in two rows and tells neither apart: no weight is guessed')
  assert.deepEqual(withSyllabusWeights(found, []), found)

  // Exams only the syllabus lists
  const fromSyllabus = examsFromSyllabus({ course: 'BIO 110', text: SYLLABUS, known: [], nowMs: NOW, locales: ['en-US'] })
  assert.deepEqual(fromSyllabus.map((e) => [e.title, e.at, e.weight, e.source, e.kind]), [
    ['Midterm exam', '2031-03-14T09:00', 0.2, 'syllabus', 'exam'],
    ['Final exam', '2031-05-09T09:00', 0.3, 'syllabus', 'exam']
  ])
  assert.ok(!fromSyllabus.some((e) => /lab|quiz/i.test(e.title)), 'a row with no dated line of its own is not an exam')

  // Everything together: the checklist's midterm is the syllabus's; the final is the syllabus's own
  const all = detectExams({ items, syllabi: { 'BIO 110': SYLLABUS }, nowMs: NOW, locales: ['en-US'] })
  assert.deepEqual(all.map((e) => [e.title, e.source, e.weight ?? null]), [
    ['Chapter 4 Quiz', 'checklist', 0.2],
    ['Practice exam', 'checklist', null],
    ['Midterm Exam', 'checklist', 0.2],
    ['Final exam', 'syllabus', 0.3]
  ])
  // Added by hand, and taken off by hand
  const added = manualExam({ course: 'BIO 110', title: 'Lab practical', at: '2031-03-21T14:00', weight: 0.15 }, NOW)!
  assert.deepEqual([added.id, added.kind, added.weight], ['manual:bio-110:lab-practical', 'exam', 0.15])
  assert.equal(manualExam({ course: 'BIO 110', title: ' ', at: '2031-03-21T14:00' }, NOW), null)
  assert.equal(manualExam({ course: 'BIO 110', title: 'Gone', at: '2031-03-01T14:00' }, NOW), null, 'a day gone by')
  const withHand = detectExams({ items, syllabi: { 'BIO 110': SYLLABUS }, manual: [added, manualExam({ course: 'BIO 110', title: 'Midterm Exam', at: '2031-03-15T10:00' }, NOW)!], dismissed: [all[1].id], nowMs: NOW, locales: ['en-US'] })
  assert.deepEqual(withHand.map((e) => [e.title, e.source, e.at.slice(0, 10)]), [
    ['Chapter 4 Quiz', 'checklist', '2031-03-07'],
    ['Midterm Exam', 'manual', '2031-03-15'],
    ['Lab practical', 'manual', '2031-03-21'],
    ['Final exam', 'syllabus', '2031-05-09']
  ])
}

const TOPICS: StudyTopic[] = [
  { id: 't1', title: 'Cells' },
  { id: 't2', title: 'Membranes' },
  { id: 't3', title: 'Energy', size: 2 },
  { id: 't4', title: 'Division' }
]

const exam = (p: Partial<StudyExam> & Pick<StudyExam, 'id' | 'at'>): StudyExam => ({ course: 'BIO 110', title: p.id, source: 'manual', kind: 'exam', ...p })
const total = (plan: StudyPlan, kind?: string): number => plan.blocks.filter((b) => !kind || b.kind === kind).reduce((a, b) => a + b.minutes, 0)
const perDay = (plan: StudyPlan): Record<string, number> => minutesByDay([plan])

function planCases(): void {
  // Counted back from the exam: Friday the 14th, weight 20% (factor 1): 5 topic-sizes × 30 = 150
  // minutes of first looks, 45 of second looks, 40 for the last day
  const midterm = exam({ id: 'midterm', at: '2031-03-14T10:00', weight: 0.2 })
  const plan = planExam(midterm, TOPICS, { nowMs: NOW })!
  assert.equal(weightFactor(0.2), 1)
  assert.equal(total(plan, 'learn'), 150)
  assert.equal(plan.short, false)
  const days = [...new Set(plan.blocks.map((b) => b.day))]
  assert.equal(days[days.length - 1], '2031-03-13', 'the last study day is the day before the exam')
  assert.ok(days[0] > TODAY, `it starts as late as it fits, not today: ${days.join(', ')}`)
  assert.deepEqual(days, daysBetween(days[0], '2031-03-13'), 'every day from the first to the last')
  assert.ok(Object.values(perDay(plan)).every((m) => m <= DEFAULT_DAILY_MINUTES), JSON.stringify(perDay(plan)))
  const final = plan.blocks.filter((b) => b.kind === 'final-review')
  assert.deepEqual([final.length, final[0].day, final[0].topicIds], [1, '2031-03-13', ['t1', 't2', 't3', 't4']], 'the last day looks over everything')
  // Topics in course order, the first on the earliest day
  const firstLook = (id: string): string => plan.blocks.find((b) => b.kind === 'learn' && b.topicIds.includes(id))!.day
  assert.ok(firstLook('t1') <= firstLook('t2') && firstLook('t2') <= firstLook('t3') && firstLook('t3') <= firstLook('t4'))
  assert.equal(plan.blocks.filter((b) => b.kind === 'learn' && b.topicIds.includes('t3')).reduce((a, b) => a + b.minutes, 0), 60, 'a topic twice the size gets twice the minutes')
  // A second look two days or more after the first
  for (const b of plan.blocks.filter((x) => x.kind === 'review')) {
    for (const id of b.topicIds) assert.ok(b.day >= addDays(firstLook(id), REVIEW_AFTER_DAYS), `${id} reviewed on ${b.day}, first seen ${firstLook(id)}`)
  }
  assert.ok(plan.blocks.every((b) => b.minutes >= MIN_BLOCK_MINUTES && b.minutes % 5 === 0))
  assert.equal(new Set(plan.blocks.map((b) => b.id)).size, plan.blocks.length)

  // More of the grade, more minutes
  const light = planExam(exam({ id: 'quiz', at: '2031-03-14T10:00', weight: 0.05, kind: 'quiz' }), TOPICS, { nowMs: NOW })!
  const heavy = planExam(exam({ id: 'final', at: '2031-03-14T10:00', weight: 0.4 }), TOPICS, { nowMs: NOW })!
  assert.ok(total(light) < total(plan) && total(plan) < total(heavy), `${total(light)} < ${total(plan)} < ${total(heavy)}`)
  assert.equal(planExam(exam({ id: 'nw', at: '2031-03-14T10:00' }), TOPICS, { nowMs: NOW })!.weight, 0.2, 'no weight known: the default for an exam')
  assert.equal(planExam(exam({ id: 'nq', at: '2031-03-14T10:00', kind: 'quiz' }), TOPICS, { nowMs: NOW })!.weight, 0.05)

  // Too few days: the day's limit is raised; when that is not enough the plan says it is short
  const soon = planExam(exam({ id: 'soon', at: '2031-03-05T09:00', weight: 0.2 }), TOPICS, { nowMs: NOW })!
  assert.deepEqual([...new Set(soon.blocks.map((b) => b.day))], ['2031-03-03', '2031-03-04'])
  assert.ok(Object.values(perDay(soon)).some((m) => m > DEFAULT_DAILY_MINUTES) && Object.values(perDay(soon)).every((m) => m <= 180), JSON.stringify(perDay(soon)))
  assert.equal(total(soon, 'learn'), 150, 'every first look still fits')
  const tomorrow = planExam(exam({ id: 'tomorrow', at: '2031-03-04T09:00', weight: 0.5 }), TOPICS, { nowMs: NOW, maxDailyMinutes: 90 })!
  assert.equal(tomorrow.short, true)
  assert.deepEqual([...new Set(tomorrow.blocks.map((b) => b.day))], [TODAY])
  assert.ok(total(tomorrow) <= 90 && tomorrow.blocks.some((b) => b.kind === 'final-review'), 'the look over everything is kept')
  assert.deepEqual([...new Set(tomorrow.blocks.filter((b) => b.kind === 'learn').flatMap((b) => b.topicIds))], ['t1', 't2', 't3', 't4'], 'every topic keeps a share of the little time there is')

  // Exam later today: today is the study day; an exam gone by has no plan
  assert.deepEqual([...new Set(planExam(exam({ id: 'today', at: '2031-03-03T18:00' }), TOPICS, { nowMs: NOW })!.blocks.map((b) => b.day))], [TODAY])
  assert.equal(planExam(exam({ id: 'gone', at: '2031-03-03T07:00' }), TOPICS, { nowMs: NOW }), null)
  // No topics known yet: the exam itself is the topic
  const bare = planExam(midterm, [], { nowMs: NOW })!
  assert.deepEqual(bare.topics.map((t) => t.title), ['midterm'])
  assert.ok(total(bare, 'learn') > 0)

  // Two exams in one week: the heavier is planned first and keeps the days nearest to it
  const big = exam({ id: 'big', at: '2031-03-14T10:00', weight: 0.4 })
  const small = exam({ id: 'small', at: '2031-03-13T10:00', weight: 0.05, kind: 'quiz' })
  const both = planExams([small, big], () => TOPICS, { nowMs: NOW })
  assert.deepEqual(both.map((p) => p.examId), ['small', 'big'], 'returned soonest first')
  const alone = planExam(big, TOPICS, { nowMs: NOW })!
  assert.deepEqual(both[1].blocks, alone.blocks, 'the heavy exam’s plan is the one it would have alone')
  const load = minutesByDay(both)
  assert.ok(Object.values(load).every((m) => m <= DEFAULT_DAILY_MINUTES), `the two share each day’s minutes: ${JSON.stringify(load)}`)
  const smallAlone = planExam(small, TOPICS, { nowMs: NOW })!
  assert.ok(both[0].blocks[0].day < smallAlone.blocks[0].day, 'the light exam starts earlier to make room')
  assert.ok(total(both[1]) > total(both[0]))
}

function rebalanceCases(): void {
  const midterm = exam({ id: 'midterm', at: '2031-03-14T10:00', weight: 0.2 })
  const plan = planExam(midterm, TOPICS, { nowMs: NOW })!
  const first = plan.blocks[0].day
  // Nothing missed: the same plan
  assert.equal(rebalancePlan(plan, NOW), plan)
  assert.deepEqual(missedBlocks(plan, NOW), [])

  // The first two study days go by; one block of the first was done
  const doneId = plan.blocks.find((b) => b.day === first)!.id
  const worked = markBlock(plan, doneId, true)
  const later = new Date(2031, 2, Number(addDays(first, 2).slice(8)), 8, 0).getTime()
  const missed = missedBlocks(worked, later)
  assert.ok(missed.length >= 1 && missed.every((b) => b.day < dayOf(later) && !b.done))
  const missedMinutes = missed.reduce((a, b) => a + b.minutes, 0)
  const again = rebalancePlan(worked, later)
  assert.equal(again.rebalancedAt, later)
  assert.deepEqual(missedBlocks(again, later), [], 'nothing is left on a day gone by')
  assert.ok(again.blocks.find((b) => b.id === doneId)?.done, 'what was done stays where it was')
  const moved = again.blocks.filter((b) => b.movedFrom)
  assert.equal(moved.reduce((a, b) => a + b.minutes, 0), missedMinutes, 'every missed minute is planned again')
  assert.ok(moved.every((b) => b.day >= dayOf(later) && b.day <= '2031-03-13'))
  assert.equal(moved[0].day, dayOf(later), 'the nearest day first')
  assert.equal(total(again), total(worked), 'the plan is as long as it was')
  const load = minutesByDay([again])
  assert.ok(Object.values(load).every((m) => m <= again.maxDailyMinutes), JSON.stringify(load))
  assert.ok(Object.values(load).some((m) => m > again.dailyMinutes), 'the days left carry more than an ordinary day')
  assert.equal(again.short, false)
  assert.equal(rebalancePlan(again, later), again, 'doing it twice changes nothing')
  assert.deepEqual(
    again.blocks.filter((b) => b.kind === 'final-review').map((b) => b.day),
    ['2031-03-13'],
    'the last day’s look over everything is still there'
  )
  assert.deepEqual(planProgress(again), { done: plan.blocks.find((b) => b.id === doneId)!.minutes, total: total(again) })

  // Everything missed until the eve of the exam: the day's most is filled, the rest is given up
  const eve = new Date(2031, 2, 13, 8, 0).getTime()
  const late = rebalancePlan(plan, eve)
  assert.equal(late.short, true)
  assert.ok(late.blocks.every((b) => b.day === '2031-03-13'))
  assert.ok(total(late) <= late.maxDailyMinutes && total(late) > late.dailyMinutes)
  // The exam has gone by: nothing is planned on a day that does not exist
  const after = rebalancePlan(plan, new Date(2031, 2, 15, 8, 0).getTime())
  assert.deepEqual(after.blocks, [])
}

function timelineCases(dir: string): void {
  const items: ExamChecklistItem[] = [
    item({ id: 'pm_1_1', title: 'Midterm Exam', dueAt: '2031-03-14T10:00', workLane: 'student-only' }),
    item({ id: 'pm_1_2', title: 'Chapter 4 Quiz', dueAt: '2031-03-07T23:59', handIn: ['quiz'] })
  ]
  const topicsOf = (): StudyTopic[] => TOPICS
  const store = new StudyTimelineStore(dir)
  assert.deepEqual(store.load(NOW), emptyTimeline(NOW), 'nothing saved yet')
  let tl = syncTimeline(store.load(NOW), { items, syllabi: { 'BIO 110': SYLLABUS }, topicsOf, nowMs: NOW, locales: ['en-US'] })
  assert.deepEqual(tl.exams.map((e) => e.title), ['Chapter 4 Quiz', 'Midterm Exam', 'Final exam'])
  assert.deepEqual(tl.plans.map((p) => p.title), ['Chapter 4 Quiz', 'Midterm Exam', 'Final exam'])
  assert.ok(store.save(tl))
  assert.deepEqual(store.load(NOW), tl, 'saved and read back')

  // The next sweep numbers its items anew: the plans and their done marks are kept
  const quizPlan = tl.plans[0]
  tl = { ...tl, plans: tl.plans.map((p) => (p === quizPlan ? markBlock(p, p.blocks[0].id, true) : p)) }
  const renumbered = items.map((x, i) => ({ ...x, id: `pm_2_${i + 5}` }))
  const next = syncTimeline(tl, { items: renumbered, syllabi: { 'BIO 110': SYLLABUS }, topicsOf, nowMs: NOW + 3_600_000, locales: ['en-US'] })
  assert.deepEqual(next.plans, tl.plans, 'the same exams: the same plans')
  assert.equal(next.plans[0].blocks[0].done, true)

  // An exam moved by the instructor is planned again; one the sweep does not list keeps its plan
  const movedItems = [{ ...renumbered[0], dueAt: '2031-03-17T10:00' }]
  const movedTl = syncTimeline(next, { items: movedItems, syllabi: {}, topicsOf, nowMs: NOW + 7_200_000, locales: ['en-US'] })
  assert.equal(movedTl.plans.find((p) => p.title === 'Midterm Exam')!.examAt, '2031-03-17T10:00')
  assert.ok(movedTl.plans.find((p) => p.title === 'Midterm Exam')!.blocks.some((b) => b.day === '2031-03-16'))
  assert.ok(movedTl.plans.some((p) => p.title === 'Chapter 4 Quiz') && movedTl.plans.some((p) => p.title === 'Final exam'), 'a sweep that missed an exam does not throw its plan away')

  // Days go by: missed blocks are moved, and an exam gone by leaves the timeline
  const thursday = new Date(2031, 2, 6, 8, 0).getTime()
  const midPlanBefore = next.plans.find((p) => p.title === 'Chapter 4 Quiz')!
  const afterMiss = syncTimeline(next, { items: renumbered, syllabi: { 'BIO 110': SYLLABUS }, topicsOf, nowMs: thursday, locales: ['en-US'] })
  const quizAfter = afterMiss.plans.find((p) => p.title === 'Chapter 4 Quiz')!
  assert.deepEqual(missedBlocks(quizAfter, thursday), [])
  assert.ok(missedBlocks(midPlanBefore, thursday).length > 0 && quizAfter.blocks.some((b) => b.movedFrom), 'the quiz plan’s missed blocks moved')
  const dayLoad = minutesByDay(afterMiss.plans)
  assert.ok(Object.values(dayLoad).every((m) => m <= 180), JSON.stringify(dayLoad))
  const nextWeek = new Date(2031, 2, 10, 8, 0).getTime()
  const gone = syncTimeline(afterMiss, { items: renumbered, syllabi: { 'BIO 110': SYLLABUS }, topicsOf, nowMs: nextWeek, locales: ['en-US'] })
  assert.deepEqual(gone.plans.map((p) => p.title), ['Midterm Exam', 'Final exam'])

  // Added and dismissed by the student
  const added = manualExam({ course: 'CHEM 101', title: 'Oral exam', at: '2031-03-20T09:00' }, NOW)!
  const withManual = syncTimeline({ ...next, manual: [added], dismissed: [next.exams.find((e) => e.title === 'Final exam')!.id] }, { items: renumbered, syllabi: { 'BIO 110': SYLLABUS }, topicsOf, nowMs: NOW, locales: ['en-US'] })
  assert.deepEqual(withManual.plans.map((p) => p.title), ['Chapter 4 Quiz', 'Midterm Exam', 'Oral exam'])
  const agenda = agendaFor(withManual, withManual.plans[0].blocks[0].day)
  assert.ok(agenda.length >= 1 && agenda.every((a) => a.block.day === withManual.plans[0].blocks[0].day))

  // A damaged file is an empty timeline, never a crash
  writeFileSync(store.filePath(), '{not json', 'utf8')
  assert.deepEqual(store.load(NOW), emptyTimeline(NOW))
}

/** Cases a review of the first version found (each one a wrong plan before its fix). */
function reviewCases(dir: string): void {
  const en = ['en-US']
  // The heavier row first: the midterm answers its own row, not the row it shares a word with
  const heavyFirst = gradingSchemeOf(['Final Exam 40%', 'Midterm 30%', 'Homework 30%'].join('\n'))
  const mid: StudyExam = { id: 'm', course: 'BIO 110', title: 'Midterm Exam', at: '2031-03-14T10:00', source: 'checklist', kind: 'exam' }
  const fin: StudyExam = { ...mid, id: 'f', title: 'Final', at: '2031-05-09T10:00' }
  const weighed = withSyllabusWeights([mid, fin], heavyFirst)
  assert.deepEqual(weighed.map((e) => [e.title, e.weight, e.weightFrom]), [['Midterm Exam', 0.3, 'Midterm'], ['Final', 0.4, 'Final Exam']])
  // A row and a title that each name something the other does not are two pieces of work: the
  // checklist's midterm takes no weight from the final's row and does not hide the syllabus's final
  const noMidRow = ['Final Exam 40%', 'Quizzes 20%', 'Homework 40%', '', 'Final exam: 2031-05-09'].join('\n')
  const split = detectExams({ items: [item({ id: 'm', title: 'Midterm Exam', dueAt: '2031-03-14T10:00', workLane: 'student-only' })], syllabi: { 'BIO 110': noMidRow }, nowMs: NOW, locales: en })
  assert.deepEqual(split.map((e) => [e.title, e.source, e.weight]), [['Midterm Exam', 'checklist', undefined], ['Final Exam', 'syllabus', 0.4]])
  assert.deepEqual(examsFromSyllabus({ course: 'BIO 110', text: noMidRow, known: [mid], nowMs: NOW, locales: en }).map((e) => [e.title, e.at, e.weight]), [['Final Exam', '2031-05-09T09:00', 0.4]])
  // …but an exam already known on the syllabus's day under another name is not listed twice
  const sameDay: StudyExam = { ...mid, id: 's', title: 'In-person assessment', at: '2031-05-09T13:00' }
  assert.deepEqual(examsFromSyllabus({ course: 'BIO 110', text: noMidRow, known: [sameDay], nowMs: NOW, locales: en }), [])

  // One course under two spellings is read once
  const twice = detectExams({
    items: [item({ id: 'x', title: 'Midterm exam', course: 'Biology 101', dueAt: '2031-03-14T10:00', workLane: 'student-only' })],
    syllabi: { 'biology  101': ['Midterm exam 40%', 'Final exam 60%', '', 'Midterm exam, March 14', 'Final exam, May 9'].join('\n') },
    nowMs: NOW,
    locales: en
  })
  assert.deepEqual(twice.map((e) => [e.title, e.source, e.weight]), [['Midterm exam', 'checklist', 0.4], ['Final exam', 'syllabus', 0.6]])

  // A stray share of something else just above the scheme is not one of its rows
  const stray = gradingSchemeOf(['Late work: 10% per day', '', 'Homework 20%', 'Midterm 30%', 'Final 40%', 'Participation 10%'].join('\n'))
  assert.deepEqual(stray.map((r) => r.label), ['Homework', 'Midterm', 'Final', 'Participation'])
  assert.deepEqual(gradingSchemeOf(['Homework 20%', 'Midterm 30%', 'Final 50%', 'Total 100%'].join('\n')).map((r) => r.label), ['Homework', 'Midterm', 'Final'])

  // What only the words name is an exam (a short plan for a midterm is the worse mistake) unless
  // it is one of a numbered run
  const worded = examsFromChecklist(
    [
      item({ id: 'w1', title: 'Midterm Exam', dueAt: '2031-03-14T10:00' }),
      item({ id: 'w2', title: 'Quiz 3', dueAt: '2031-03-10T10:00' }),
      item({ id: 'w3', title: 'Quiz 4', dueAt: '2031-03-17T10:00' })
    ],
    NOW
  )
  assert.deepEqual(worded.map((e) => [e.title, e.kind]), [['Quiz 3', 'quiz'], ['Midterm Exam', 'exam'], ['Quiz 4', 'quiz']])

  // Rebalanced twice: no two blocks share an id, so a done mark stays on one block
  const plan = planExam(exam({ id: 'ids', at: '2031-03-14T10:00', weight: 0.3 }), TOPICS, { nowMs: NOW })!
  const d1 = new Date(2031, 2, 8, 8, 0).getTime()
  const d2 = new Date(2031, 2, 11, 8, 0).getTime()
  const once = rebalancePlan(plan, d1)
  const again = rebalancePlan(once, d2)
  assert.ok(again.blocks.some((b) => b.movedFrom) && again !== once)
  assert.equal(new Set(again.blocks.map((b) => b.id)).size, again.blocks.length, again.blocks.map((b) => b.id).join(' '))

  // Two plans that both missed days share the days left: together never above a day's most
  const store = new StudyTimelineStore(join(dir, 'review'))
  const two: ExamChecklistItem[] = [
    item({ id: 'p1', title: 'Midterm Exam', dueAt: '2031-03-14T10:00', workLane: 'student-only' }),
    item({ id: 'p2', title: 'Lab practical', course: 'CHEM 120', dueAt: '2031-03-14T15:00', workLane: 'student-only' })
  ]
  const topicsOf = (): StudyTopic[] => TOPICS
  const start = syncTimeline(store.load(NOW), { items: two, topicsOf, nowMs: NOW, locales: en })
  assert.equal(start.plans.length, 2)
  // One block done in each, so both are kept as they are and only rebalanced
  const touched = { ...start, plans: start.plans.map((p) => markBlock(p, p.blocks[0].id, true)) }
  const eve = new Date(2031, 2, 12, 8, 0).getTime()
  const synced = syncTimeline(touched, { items: two, topicsOf, nowMs: eve, locales: en })
  assert.ok(synced.plans.every((p) => p.rebalancedAt === eve), 'both were rebalanced')
  const load = minutesByDay(synced.plans)
  const most = Math.max(...synced.plans.map((p) => p.maxDailyMinutes))
  assert.ok(Object.entries(load).every(([day, m]) => day < dayOf(eve) || m <= most), JSON.stringify(load))

  // A plan nothing was done in follows the topics learned since; one already begun is kept
  const bare = syncTimeline(store.load(NOW), { items: two.slice(0, 1), topicsOf: () => [], nowMs: NOW, locales: en })
  assert.deepEqual(bare.plans[0].topics.map((t) => t.id), ['*'])
  const learned = syncTimeline(bare, { items: two.slice(0, 1), topicsOf, nowMs: NOW, locales: en })
  assert.deepEqual(learned.plans[0].topics.map((t) => t.id), TOPICS.map((t) => t.id))
  const begun = { ...bare, plans: [markBlock(bare.plans[0], bare.plans[0].blocks[0].id, true)] }
  assert.deepEqual(syncTimeline(begun, { items: two.slice(0, 1), topicsOf, nowMs: NOW, locales: en }).plans[0].topics.map((t) => t.id), ['*'])
}

export const suite: TestSuite = {
  name: 'study planner (S2: exam detection, backward plan, rebalance)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'af-study-planner-'))
    try {
      ctx.step?.('days and dates')
      dayCases()
      ctx.step?.('detection')
      detectionCases()
      ctx.step?.('plan')
      planCases()
      ctx.step?.('rebalance')
      rebalanceCases()
      ctx.step?.('timeline')
      timelineCases(dir)
      ctx.step?.('review cases')
      reviewCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ study planner: dates, exam detection, grading-scheme weights, backward plan, weight priority, missed-day rebalance, timeline store')
  }
}
