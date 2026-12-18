/**
 * The one schedule Home, Courses and Calendar share (`src/autofill/schedule-model.ts`): tasks,
 * Study exams and study blocks in one list, nothing listed twice. Zero network, zero API spend.
 */
import assert from 'node:assert/strict'
import type { PortalMissionItem, StudyExamView, StudyOverview } from '@copilot/shared'
import { buildUnifiedSchedule, schedulePill } from '../../src/autofill/schedule-model'
import type { SuiteContext, TestSuite } from './suites'

function task(over: Partial<PortalMissionItem>): PortalMissionItem {
  return {
    id: 't',
    title: 'Problem Set 4',
    course: 'ECON 321',
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    dueLabel: '',
    dueAt: '2026-12-16T23:59',
    summary: '',
    url: 'https://portal.example.edu/x',
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...over
  }
}

function exam(over: Partial<StudyExamView>): StudyExamView {
  return { id: 'e', course: 'ECON 321', title: 'Midterm', at: '2026-12-20T10:00', kind: 'exam', source: 'manual', daysLeft: 5, plan: null, ...over }
}

export const suite: TestSuite = {
  name: 'unified-schedule',
  async run(ctx: SuiteContext): Promise<void> {
    ctx.step?.('tasks, exams and study blocks merge into one list without duplicates')
    const now = new Date(2026, 11, 15, 18, 0) // Dec 15, 2026 6 PM local
    const items: PortalMissionItem[] = [
      task({ id: 'late', title: 'Reading Response', dueAt: '2026-12-14T23:59' }),
      task({ id: 'hw', title: 'Problem Set 4', dueAt: '2026-12-15T23:59' }),
      task({ id: 'q3', title: 'Quiz 3', course: 'BIO 110', dueAt: '2026-12-18T09:00' }),
      task({ id: 'q4', title: 'Quiz 4', course: 'BIO 110', dueAt: '2026-12-18T09:00' }),
      task({ id: 'done', title: 'Essay 1', dueAt: '2026-12-10T23:59', status: 'completed' }),
      task({ id: 'nodate', title: 'Lab notebook', dueAt: undefined, dueLabel: '' }),
      task({ id: 'note', title: 'Welcome back', bucket: 'note', dueAt: '2026-12-15T09:00' })
    ]
    const study: StudyOverview = {
      today: '2026-12-15',
      dailyMinutes: 45,
      exams: [
        // One sitting of two checklist quizzes: joins both tasks, adds no row of its own
        exam({ id: 'checklist:bio-110:quiz-3', course: 'bio 110', title: 'Quiz 3 + Quiz 4', at: '2026-12-18T09:00', kind: 'quiz', source: 'checklist', itemId: 'q3' }),
        exam({
          id: 'syllabus:econ-321:midterm',
          source: 'syllabus',
          plan: {
            short: false,
            doneMinutes: 0,
            totalMinutes: 60,
            blocks: [
              { id: 'b1', day: '2026-12-15', kind: 'learn', minutes: 30, topicIds: ['t1'], topics: ['Elasticity'], done: false },
              { id: 'b2', day: '2026-12-17', kind: 'review', minutes: 30, topicIds: ['t1'], topics: ['Elasticity'], done: false }
            ]
          }
        })
      ],
      agenda: [
        { examId: 'syllabus:econ-321:midterm', examTitle: 'Midterm', course: 'ECON 321', block: { id: 'b1', day: '2026-12-15', kind: 'learn', minutes: 30, topicIds: ['t1'], topics: ['Elasticity'], done: false } }
      ],
      courses: ['ECON 321', 'BIO 110', 'HIST 200']
    }

    const s = buildUnifiedSchedule(items, study, now)
    const keys = s.entries.map((e) => e.key)
    assert.equal(new Set(keys).size, keys.length, 'every entry is listed once')
    assert.ok(!keys.includes('task:note'), 'announcements stay out')
    assert.ok(!keys.some((k) => k.startsWith('exam:checklist:')), 'a checklist exam is its task, not a second row')
    assert.equal(keys.filter((k) => k.startsWith('study:')).length, 2, 'agenda block b1 is not listed again')

    const q3 = s.entries.find((e) => e.key === 'task:q3')!
    const q4 = s.entries.find((e) => e.key === 'task:q4')!
    assert.equal(q3.kind, 'quiz')
    assert.equal(q4.kind, 'quiz')
    assert.equal(q3.exam?.id, 'checklist:bio-110:quiz-3')

    const midterm = s.entries.find((e) => e.key === 'exam:syllabus:econ-321:midterm')!
    assert.equal(midterm.kind, 'exam')
    assert.equal(midterm.timed, true)

    ctx.step?.('urgency, pills and order')
    assert.equal(s.entries.find((e) => e.key === 'task:late')!.urgency, 'overdue')
    assert.equal(s.entries.find((e) => e.key === 'task:done')!.urgency, 'past')
    assert.deepEqual(schedulePill(s.entries.find((e) => e.key === 'task:late')!), { label: 'Overdue', tone: 'overdue' })
    assert.deepEqual(schedulePill(s.entries.find((e) => e.key === 'task:hw')!), { label: 'Due today', tone: 'due' })
    assert.deepEqual(schedulePill(q3), { label: 'Quiz', tone: 'due' })
    assert.deepEqual(schedulePill(s.entries.find((e) => e.key === 'study:syllabus:econ-321:midterm:b1')!), { label: 'Study · 30 min', tone: 'study' })
    assert.equal(schedulePill(s.entries.find((e) => e.key === 'task:done')!), null)
    assert.equal(s.entries[s.entries.length - 1].key, 'task:nodate', 'undated last')
    assert.deepEqual(s.undated.map((e) => e.key), ['task:nodate'])
    // On Dec 15 the study block (end of day) sorts with the 23:59 assignment: assignment first
    assert.deepEqual(s.byDay.get('2026-12-15')!.map((e) => e.kind), ['assignment', 'study'])

    ctx.step?.('counts and courses')
    assert.deepEqual(s.counts, { open: 6, overdue: 1, dueToday: 1, studyBlocksToday: 1, studyMinutesToday: 30 })
    assert.deepEqual(s.courses.map((c) => c.name), ['BIO 110', 'ECON 321', 'HIST 200'], 'courses grouped case-blind; Study-only courses kept')
    const econ = s.courses.find((c) => c.name === 'ECON 321')!
    assert.equal(econ.overdue, 1)
    assert.equal(econ.next?.key, 'task:hw')
    assert.equal(econ.nextExam?.key, 'exam:syllabus:econ-321:midterm')
    assert.equal(s.courses.find((c) => c.name === 'HIST 200')!.entries.length, 0)

    ctx.step?.('the exam\'s task id joins first; titles only as a fallback')
    const renamed: PortalMissionItem[] = [
      task({ id: 'mid-task', title: 'Midterm Exam (in class)', course: 'Econ 321 - Sec 1', dueAt: '2026-12-20T10:00' }),
      task({ id: 'other', title: 'Midterm', course: 'ECON 321', dueAt: '2026-12-21T10:00' })
    ]
    const linked = buildUnifiedSchedule(renamed, { ...study, exams: [exam({ id: 'checklist:econ-321:midterm', source: 'checklist', itemId: 'mid-task' })], agenda: [] }, now)
    assert.equal(linked.entries.find((e) => e.key === 'task:mid-task')!.kind, 'exam', 'id join holds when course and title differ')
    assert.ok(!linked.entries.some((e) => e.key.startsWith('exam:')), 'the linked exam is not listed again')
    // A stale id (an earlier sweep's) falls back to the course + title match
    const stale = buildUnifiedSchedule(renamed, { ...study, exams: [exam({ id: 'checklist:econ-321:midterm', source: 'checklist', itemId: 'gone' })], agenda: [] }, now)
    assert.equal(stale.entries.find((e) => e.key === 'task:other')!.kind, 'exam')
    assert.equal(stale.entries.find((e) => e.key === 'task:mid-task')!.kind, 'assignment')

    ctx.step?.('no Study overview yet: tasks alone')
    const bare = buildUnifiedSchedule(items, null, now)
    assert.ok(bare.entries.every((e) => e.key.startsWith('task:')))
    assert.equal(bare.entries.find((e) => e.key === 'task:q3')!.kind, 'assignment')
  }
}
