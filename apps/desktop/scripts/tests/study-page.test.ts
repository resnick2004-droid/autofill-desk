/**
 * The Study page's numbers (NOT-10 part ui-study, the captain's streak answer): a streak day is any
 * practice, kept apart from the daily goal, and paused on days nothing is due; readiness, a unit's
 * ideas, the follow-up after a miss and the next-review words are what the page shows. Plain data in,
 * words and numbers out; no screen, no service. The drawn states are the layout audit's.
 */
import assert from 'node:assert/strict'
import type { StudyPracticeCourseView, StudyQuestionView } from '@copilot/shared'
import { answersByDay, habitOf } from '../../electron/services/autofill/portal/study/practice/habit'
import { FULL_TEST_SIZE, QUICK_SIZE, minutesOfAnswers, nextReviewWords, readinessPercent, unitRows, withFollowUp } from '../../src/autofill/tabs/study/practice-model'
import type { TestSuite } from './suites'

/** Friday 2031-03-07, local. */
const at = (day: number, hour = 10): number => new Date(2031, 2, day, hour, 0).getTime()
const key = (day: number): string => `2031-03-${String(day).padStart(2, '0')}`

const concept = (conceptId: string, title: string, unitTitle: string, level: 'unseen' | 'shaky' | 'solid', retrievability: number) => ({ conceptId, title, unitTitle, level, retrievability })
const VIEW: StudyPracticeCourseView = {
  course: 'ECON 210',
  answered: 12,
  dueNow: 0,
  grades: [],
  outside: [],
  concepts: [
    concept('a', 'Demand Schedule', 'Unit 1: Supply and Demand', 'solid', 0.9),
    concept('b', 'Equilibrium Price', 'Unit 1: Supply and Demand', 'shaky', 0.5),
    concept('c', 'Price elasticity', 'Unit 2: Elasticity', 'unseen', 0.3),
    concept('d', 'Total revenue test', 'Unit 2: Elasticity', 'unseen', 0)
  ],
  units: [
    { unitId: 'm1', title: 'Unit 1: Supply and Demand', questions: 6, checked: 6, droppedNoAnchor: 0, droppedOther: 0 },
    { unitId: 'm2', title: 'Unit 2: Elasticity', questions: 4, checked: 4, droppedNoAnchor: 0, droppedOther: 0 }
  ],
  formats: []
}

const q = (id: string): StudyQuestionView => ({ id, unitTitle: 'Unit 2', conceptTitle: 'Price elasticity', format: 'multiple-choice', stem: `Question ${id}`, choices: ['A', 'B'], madeBy: 'model', why: 'due' })

export const suite: TestSuite = {
  name: 'study page (streak, goal, readiness, follow-up, next review)',
  run() {
    // Streak: any practice counts, and each day is counted once however many answers it holds
    const days = answersByDay([at(5, 9), at(5, 18), at(6, 8), at(7, 12)])
    assert.deepEqual(days, { [key(5)]: 2, [key(6)]: 1, [key(7)]: 1 })
    const everyDayDue = (): boolean => true
    assert.equal(habitOf({ answers: days, today: key(7), dueOn: everyDayDue, goalMinutes: 60 }).streakDays, 3)

    // A day that was due and not practised ends the streak (March 4 was due, March 3 is before it)
    const gap = answersByDay([at(3), at(5), at(6), at(7)])
    assert.equal(habitOf({ answers: gap, today: key(7), dueOn: everyDayDue, goalMinutes: 60 }).streakDays, 3)

    // A day nothing was due neither adds nor breaks: March 4 had nothing planned, so the streak runs through it
    const pausedGap = habitOf({ answers: gap, today: key(7), dueOn: (d) => d !== key(4), goalMinutes: 60 })
    assert.equal(pausedGap.streakDays, 4)

    // Today is still open: nothing practised yet does not end yesterday's streak
    const open = habitOf({ answers: answersByDay([at(5), at(6)]), today: key(7), dueOn: everyDayDue, goalMinutes: 60 })
    assert.deepEqual([open.streakDays, open.practicedToday], [2, false])

    // No practice at all: no streak, whatever is due
    assert.equal(habitOf({ answers: {}, today: key(7), dueOn: everyDayDue, goalMinutes: 60 }).streakDays, 0)

    // The goal is kept apart: 40 answers at 45 seconds is 30 minutes, and the streak is the same with a goal of 10 or 300
    const forty = answersByDay(Array.from({ length: 40 }, (_, i) => at(7, 8) + i * 1000))
    const small = habitOf({ answers: forty, today: key(7), dueOn: everyDayDue, goalMinutes: 10 })
    const big = habitOf({ answers: forty, today: key(7), dueOn: everyDayDue, goalMinutes: 300 })
    assert.equal(small.minutesToday, 30)
    assert.equal(small.streakDays, big.streakDays)
    assert.equal(habitOf({ answers: forty, today: key(7), dueOn: () => false, goalMinutes: 60 }).paused, true, 'nothing due today: paused')

    // Readiness: an idea not studied yet counts as nothing known, whatever chance is stored
    const rows = unitRows(VIEW)
    assert.deepEqual(rows.map((r) => [r.unitId, r.ideas.length]), [['m1', 2], ['m2', 2]])
    assert.equal(readinessPercent(rows), Math.round(((0.9 + 0.5 + 0 + 0) / 4) * 100))
    assert.deepEqual(rows[1].ideas.map((c) => c.conceptId), ['c', 'd'], 'ideas not studied yet keep the course order')
    assert.equal(rows[0].ideas[0].conceptId, 'b', 'the weakest idea of a unit comes first')
    assert.deepEqual(unitRows(VIEW, ['m2']).map((r) => r.unitId), ['m2'], 'a test counts only its own units')
    assert.equal(readinessPercent(unitRows(VIEW, ['m2'])), 0)

    // The follow-up goes right after the missed question, once
    const queue = [q('1'), q('2'), q('3')]
    assert.deepEqual(withFollowUp(queue, 0, q('f')).map((x) => x.id), ['1', 'f', '2', '3'])
    assert.deepEqual(withFollowUp(withFollowUp(queue, 0, q('f')), 0, q('f')).map((x) => x.id), ['1', 'f', '2', '3'], 'asking twice adds it once')
    assert.deepEqual(withFollowUp(queue, 1, undefined).map((x) => x.id), ['1', '2', '3'])

    // Next review, in words (now is Friday March 7 at 10:00)
    const now = new Date(2031, 2, 7, 10, 0)
    assert.equal(nextReviewWords({ dueNow: 3 }, now), '3 ideas are ready to review now')
    assert.equal(nextReviewWords({ dueNow: 0 }, now), 'Nothing is scheduled yet')
    assert.equal(nextReviewWords({ dueNow: 0, nextReviewAt: new Date(2031, 2, 8, 9, 0).toISOString() }, now), 'Tomorrow')
    assert.equal(nextReviewWords({ dueNow: 0, nextReviewAt: new Date(2031, 2, 10, 9, 0).toISOString() }, now), 'Monday')

    // "About 15 minutes" is 20 answers at 45 seconds each
    assert.equal(QUICK_SIZE, 20)
    assert.equal(FULL_TEST_SIZE, 30)
    assert.equal(minutesOfAnswers(0), 0)
    assert.equal(minutesOfAnswers(2), 2, 'a short sitting is never 0 minutes')
  }
}
