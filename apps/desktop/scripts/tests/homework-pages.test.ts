/**
 * Today and Homework (NOT-10, ui-homework): the tabs and groups a student sees, the one button on
 * each row, the three steps that follow the mode, the one question that names every task Start all
 * would hand in, Up next's order, and the Check page's order and wording. A new task stays on
 * Review first; nothing here lets a task run in a submit mode without the student's confirm.
 * Pure functions over made-up tasks; zero network.
 */
import assert from 'node:assert/strict'
import type { AutoFillActionLogEntry, PortalMissionItem, StudyOverview } from '@copilot/shared'
import { boundAnswers } from '../../electron/services/autofill/portal/mission/task-outcome'
import { actionLineOf, checkAnswersOf, checkCountWords, handInChipOf } from '../../src/autofill/homework/check-model'
import { courseCodeOf, handInTasksOf, homeworkGroupsOf, homeworkRowOf, homeworkTabsOf, panelStepsOf, startAllOf } from '../../src/autofill/homework/homework-model'
import { greetingOf, todayListOf, upNextOf } from '../../src/autofill/homework/today-page-model'
import type { TestSuite } from './suites'

// A Saturday morning; due dates are written against it
const NOW = new Date(2026, 11, 19, 10, 0)
const at = (days: number, hour = 23, minute = 59): string => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + days, hour, minute)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function task(p: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id'>): PortalMissionItem {
  return {
    title: `Task ${p.id}`,
    course: 'ECON 210 — Principles of Microeconomics (Section 351, Spring)',
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    workLane: 'fillable',
    dueLabel: '',
    summary: '',
    url: `https://learn.example.edu/work/${p.id}`,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...p
  }
}

const overview = (examDays: number | null): StudyOverview =>
  ({
    today: at(0).slice(0, 10),
    habit: { streakDays: 3, practicedToday: false, paused: false, minutesToday: 0, goalMinutes: 30 },
    dailyMinutes: 30,
    exams: examDays === null ? [] : [{ id: 'e1', course: 'ECON 210', title: 'Midterm 2', at: at(examDays, 10, 0), kind: 'exam', source: 'checklist', weight: 0.2, daysLeft: examDays, plan: null }],
    agenda: [],
    courses: ['ECON 210']
  }) as unknown as StudyOverview

function tabAndGroupCases(): void {
  const items = [
    task({ id: 'late', dueAt: at(-1) }),
    task({ id: 'today', dueAt: at(0) }),
    task({ id: 'week', dueAt: at(3) }),
    task({ id: 'ready', status: 'ready-review', dueAt: at(1) }),
    task({ id: 'done', status: 'completed', dueAt: at(-6) }),
    task({ id: 'note', bucket: 'note' })
  ]
  const tabs = homeworkTabsOf(items)
  assert.deepEqual(tabs.list.map((i) => i.id), ['late', 'today', 'week'], 'To do: work still to start')
  assert.deepEqual(tabs.ready.map((i) => i.id), ['ready'], 'Ready to check: finished by the app, not handed in')
  assert.deepEqual(tabs.done.map((i) => i.id), ['done'])

  const groups = homeworkGroupsOf(tabs.list, NOW)
  assert.deepEqual(groups.map((g) => [g.label, g.items.map((i) => i.id)]), [['Overdue', ['late']], ['Today', ['today']], ['This week', ['week']]])
}

function rowCases(): void {
  const row = (p: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id'>, kind?: 'exam' | 'quiz') => homeworkRowOf(task(p), NOW, kind)
  assert.equal(courseCodeOf('ECON 210 — Principles of Microeconomics (Section 351, Spring)'), 'ECON 210')
  assert.equal(courseCodeOf('HIST152 Early Modern Europe'), 'HIST 152')
  const start = row({ id: 'a', dueAt: at(-1) })
  assert.deepEqual([start.button.kind, start.button.label, start.pill.label], ['start', 'Start', 'Overdue'])
  assert.equal(row({ id: 'b', dueAt: at(0) }).pill.label, 'Due today')
  assert.deepEqual([row({ id: 'c', status: 'ready-review' }).button.label, row({ id: 'c', status: 'ready-review' }).pill.label], ['Check', 'Ready to check'])
  assert.equal(row({ id: 'd', workLane: 'student-only' }).button.label, 'Practice', 'work only the student can do never offers Start')
  assert.equal(row({ id: 'e' }, 'exam').button.kind, 'start', 'a test the app can fill keeps its Start: the student may choose to run it')
  assert.equal(row({ id: 'e2', workLane: 'copilot-prep' }, 'exam').button.kind, 'start', 'a take-home exam the app prepares a file for keeps its Start')
  assert.equal(row({ id: 'e3', url: '' }, 'exam').button.kind, 'practice', 'an exam with no link to open is practised')
  assert.equal(row({ id: 'f', url: '' }).button.disabled, true, 'nothing to open without a link')
}

function panelStepCases(): void {
  const steps = (completionMode: PortalMissionItem['completionMode']): string[] => panelStepsOf(task({ id: 'p', completionMode }))
  assert.equal(steps('fill-and-review')[2], 'Stops there so you can check them, then you hand it in.')
  assert.equal(steps('fill-and-submit')[2], 'Hands it in for you.')
  assert.equal(steps('prepare-only')[2], 'Touches nothing on the page; you type or paste them.')
  assert.match(steps('submit-steps')[1], /one question at a time/)
  assert.equal(new Set(['fill-and-review', 'fill-and-submit', 'prepare-only', 'submit-steps'].map((m) => steps(m as never).join('|'))).size, 4, 'each mode reads differently')
  assert.match(panelStepsOf(task({ id: 'x', workLane: 'student-only' }))[0], /cannot do this one/)
}

function startAllCases(): void {
  const review = task({ id: 'r' })
  const submit = task({ id: 's', title: 'Lab 6 pre-lab quiz', completionMode: 'fill-and-submit' })
  const steps = task({ id: 't', completionMode: 'submit-steps' })
  const prepare = task({ id: 'p', completionMode: 'prepare-only' })
  const deliverable = task({ id: 'd', workLane: 'copilot-prep', completionMode: 'fill-and-submit' })
  const everyone = [review, submit, steps, prepare, deliverable]
  assert.deepEqual(handInTasksOf(everyone).map((i) => i.id), ['s', 't'], 'the one question names each task that sends something on the page, no others')
  assert.deepEqual(handInTasksOf([review, prepare]), [], 'Review first and Prepare only never ask')

  const proctored = task({ id: 'x', assessment: { kind: 'quiz', proctored: true, signals: ['proctoring-tool'] } })
  const graded = task({ id: 'g', assessment: { kind: 'quiz', proctored: false, signals: ['timer'] } })
  const mine = task({ id: 'm', workLane: 'student-only' })
  const noLink = task({ id: 'n', url: '' })
  const running = task({ id: 'u', status: 'running' })
  assert.deepEqual(startAllOf([review, proctored, graded, mine, noLink, running]).map((i) => i.id), ['r', 'g'], 'Start all skips proctored, student-only, link-less and running tasks; a graded quiz only informs')
}

function upNextCases(): void {
  const late = task({ id: 'late', dueAt: at(-1) })
  const today = task({ id: 'today', dueAt: at(0) })
  const ready = task({ id: 'ready', status: 'ready-review', dueAt: at(5) })
  const kind = (items: PortalMissionItem[], o: StudyOverview | null = overview(2)): string | undefined => upNextOf(items, NOW, o)?.kind
  assert.equal(kind([late, today, ready]), 'check', 'finished work to check comes before anything due')
  assert.equal(kind([late, today]), 'today', 'due today comes before overdue')
  assert.equal(kind([late]), 'overdue', 'overdue comes before study')
  assert.equal(kind([]), 'study', 'with nothing due, study for the next test')
  assert.equal(kind([], overview(null)), undefined, 'nothing at all: no card')
  const next = upNextOf([late, today], NOW, null)!
  assert.deepEqual([next.button, 'item' in next ? next.item.id : ''], ['Start', 'today'])
  const kinds = new Map<string, 'exam' | 'quiz'>([['nolink', 'exam']])
  const noLinkExam = upNextOf([task({ id: 'nolink', dueAt: at(0), url: '' })], NOW, null, kinds)!
  assert.deepEqual([noLinkExam.kind === 'study' ? '' : noLinkExam.button, noLinkExam.kind === 'study' ? null : noLinkExam.action], ['Practice', 'practice'], 'an exam with no link due today reads Practice and opens practice, as its row does')
  const noLink = upNextOf([task({ id: 'nl2', dueAt: at(0), url: '' })], NOW, null)!
  assert.equal(noLink.kind !== 'study' && noLink.kind !== 'check' && noLink.disabled, true, 'a task with no link cannot be started from Up next, as in its row')

  const shortList = todayListOf([late, today, ready, task({ id: 'far', dueAt: at(40) })], NOW, 'ready')
  assert.deepEqual(shortList.map((i) => i.id), ['late', 'today'], 'the short list leaves out the Up next task and work far off')
  assert.equal(greetingOf(new Date(2026, 11, 19, 8), 'Sam Lee'), 'Good morning, Sam')
  assert.equal(greetingOf(new Date(2026, 11, 19, 20), ''), 'Good evening')
}

function checkPageCases(): void {
  const done = task({
    id: 'ps6',
    status: 'ready-review',
    result: {
      ranAs: 'fill-and-review',
      filled: 3,
      total: 4,
      prepared: 0,
      submitted: false,
      sources: [{ title: 'Unit 3 slides', sourceKind: 'slides' }],
      answers: [
        { label: '1. Marginal cost at 40 units', value: '$12.50', state: 'filled' },
        { label: '2. Explain why average cost rises', value: 'Diminishing returns.', state: 'unsure', reason: 'The page did not show this answer as saved' },
        { label: '3. Shut-down rule', value: 'Price below AVC.', state: 'filled' },
        { label: '4. Graph', value: 'Sketch kept in the file', state: 'prepared' }
      ],
      finishedAt: NOW.getTime()
    }
  })
  const longLabel = `${'x'.repeat(119)} then more words after the cut`
  const cutLabel = boundAnswers([{ label: longLabel, value: 'Fixed costs fall per unit.', outcome: 'verified' }])[0].label
  assert.equal(cutLabel.endsWith(' '), true, 'the record cut lands on a space and keeps it')
  const longWritten = task({
    id: 'long',
    status: 'ready-review',
    result: {
      ranAs: 'fill-and-review', filled: 1, total: 1, prepared: 0, submitted: false, sources: [], finishedAt: NOW.getTime(),
      answers: [{ label: cutLabel, value: 'Fixed costs fall per unit.', state: 'filled' }],
      written: [{ label: longLabel.replace(' then ', '\n then '), text: 'Fixed costs fall per unit.' }]
    }
  })
  assert.equal(checkAnswersOf(longWritten).length, 1, 'a written text whose long label the record cut and cleaned is the same answer, not a second one')
  const answers = checkAnswersOf(done)
  assert.deepEqual(answers.map((a) => a.state), ['unsure', 'prepared', 'filled', 'filled'], 'unsure first, then only-prepared, then the filled ones in page order')
  assert.equal(answers[2].label.startsWith('1.'), true)
  assert.equal(checkCountWords(answers), '4 answers · 2 need a look')
  assert.equal(checkCountWords(answers.filter((a) => a.state === 'filled')), '2 answers · all confirmed by the page')

  const entry = (p: Partial<AutoFillActionLogEntry>): AutoFillActionLogEntry => ({ ts: '2026-12-19T10:00:00.000Z', action: 'click', path: 'x', mode: 'fill-and-review', outcome: 'allowed', reason: '', ...p })
  assert.equal(actionLineOf(entry({ action: 'answer', label: 'Question 3' })), 'Typed an answer · Question 3')
  assert.equal(actionLineOf(entry({ action: 'final-submit', outcome: 'refused' })), 'Did not hand in', 'a refused hand-in never reads as handed in')
  assert.equal(actionLineOf(entry({ action: 'question-submit', label: 'Check' })), 'Checked one question · Check', "one question's own Check is not a hand-in")
  assert.equal(actionLineOf(entry({ action: 'question-submit', outcome: 'refused' })), 'Did not check a question')

  const withResult = (status: PortalMissionItem['status'], submitted: boolean): PortalMissionItem => task({ id: 'h', status, result: { ranAs: 'fill-and-submit', filled: 1, total: 1, prepared: 0, submitted, sources: [], finishedAt: 1 } })
  assert.equal(handInChipOf(withResult('completed', true))!.label, 'The app handed it in')
  assert.equal(handInChipOf(withResult('completed', false))!.label, 'Marked done', 'a Submit for me run that found no hand-in button was not handed in')
  assert.equal(handInChipOf(task({ id: 'm', status: 'completed' }))!.label, 'Marked done')
  assert.equal(handInChipOf(task({ id: 's', status: 'skipped' }))!.label, 'Skipped')
  assert.equal(handInChipOf(withResult('ready-review', true)), null, 'Step by step checked questions and stopped before the final hand-in: nothing was handed in yet')
  assert.equal(handInChipOf(done), null, 'a task waiting to be checked has no hand-in chip yet')
}

function answerRecordCases(): void {
  const rows = [
    { label: 'Q1', value: '$12.50', outcome: 'verified' as const },
    { label: 'Q2', value: 'Because of diminishing returns', outcome: 'unverified' as const, reason: 'The page did not confirm it' },
    { label: 'Q3', value: 'Saved to the file', outcome: 'skipped' as const, held: 'prepared' as const, reason: 'Wording that no code reads' },
    { label: 'Q4', value: 'repeat of a wrong answer', outcome: 'skipped' as const, reason: 'Not entered: a repeat' },
    { label: 'Q7', value: 'typed text', outcome: 'skipped' as const, held: 'left-in-field' as const, reason: 'the field could not be put back: clear it yourself' },
    { label: 'Q8', value: 'af_3_1', shown: 'Elastic, because the elasticity is about −1.22', outcome: 'verified' as const },
    { label: 'Q5', value: '', outcome: 'verified' as const },
    { label: 'Q6', value: 'x'.repeat(500), outcome: 'verified' as const }
  ]
  const out = boundAnswers(rows)
  assert.deepEqual(out.map((a) => [a.label, a.state]), [['Q1', 'filled'], ['Q2', 'unsure'], ['Q3', 'prepared'], ['Q7', 'unsure'], ['Q8', 'filled'], ['Q6', 'filled']], 'a passed-over question or an empty answer is not an answer; a held row is told by the runner mark, not by its wording; a field left holding typed text needs a look')
  assert.equal(out[5].value.length, 300, 'a long answer is cut short')
  assert.equal(boundAnswers(Array.from({ length: 90 }, (_, i) => ({ label: `Q${i}`, value: 'a', outcome: 'verified' as const }))).length, 60, 'at most 60 answers are kept')
  assert.equal(out[4].value, 'Elastic, because the elasticity is about −1.22', 'a choice answer is kept as the option’s words, not its internal id')
  assert.match(out[3].reason ?? '', /clear it yourself/)
  assert.deepEqual(boundAnswers(undefined), [])
}

export const suite: TestSuite = {
  name: 'Today and Homework (tabs, groups, row button, panel steps, Start all, Up next, Check page, answer record)',
  run: async () => {
    tabAndGroupCases()
    rowCases()
    panelStepCases()
    startAllCases()
    upNextCases()
    checkPageCases()
    answerRecordCases()
  }
}
