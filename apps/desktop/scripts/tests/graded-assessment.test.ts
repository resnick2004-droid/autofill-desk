/**
 * Owner's answer (2026-12-19): non-proctored graded quizzes and tests follow the same choice;
 * "detect them from course data, then page signals (attempt, timer, one attempt), and label them
 * before the student picks. Proctored refusal stays." Also: "Show the course's AI-use rule beside a task, never blocking."
 */
import assert from 'node:assert/strict'
import { extractAiUseRule } from '../../electron/services/autofill/portal/course/ai-use-rule'
import { assessmentFromCourseData, assessmentFromPage, assessmentLine, mergeAssessment } from '../../electron/services/autofill/portal/mission/graded-assessment'

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

console.log('graded-assessment.test.ts')

test('course data labels a quiz before any page is opened; homework is not labelled', () => {
  assert.deepEqual(assessmentFromCourseData({ title: 'Quiz 3: Chapter 4', courseDataId: 'quiz:5521', handIn: ['quiz'] }), { kind: 'quiz', proctored: false, signals: ['course-data-quiz'] })
  assert.deepEqual(assessmentFromCourseData({ title: 'Midterm Exam', handIn: ['quiz'] }), { kind: 'test', proctored: false, signals: ['course-data-quiz', 'exam-title'] })
  assert.equal(assessmentFromCourseData({ title: 'Week 2 Response', courseDataId: 'assignment:88', handIn: ['text'] }), null)
  assert.equal(assessmentFromCourseData({ title: 'Quiz-style practice set', handIn: ['file'] }), null, 'a title alone does not make it graded')
})

test('page signals: a timer, one attempt, or a proctoring tool', () => {
  const timed = assessmentFromPage({ title: 'Chapter 4 Quiz', documentText: 'Time limit: 45 minutes. Attempts allowed: 1. Question 1 of 12' })
  assert.deepEqual(timed?.signals, ['timer', 'one-attempt'])
  assert.equal(timed?.proctored, false)
  assert.deepEqual(assessmentFromPage({ title: 'Quiz', documentText: 'Answer all questions', hasTimerElement: true })?.signals, ['timer'])
  const locked = assessmentFromPage({ title: 'Final Exam', documentText: 'This exam requires Respondus LockDown Browser.' })
  assert.equal(locked?.proctored, true)
  assert.equal(locked?.kind, 'test')
  assert.equal(assessmentFromPage({ title: 'Homework 5', documentText: 'Solve the following problems. 3 attempts allowed.' }), null)
})

test('the two readings merge and a proctored finding wins', () => {
  const merged = mergeAssessment(assessmentFromCourseData({ title: 'Quiz 1', handIn: ['quiz'] }), assessmentFromPage({ title: 'Quiz 1', documentText: 'Time limit: 20 minutes', proctored: true }))
  assert.equal(merged?.proctored, true)
  assert.deepEqual(merged?.signals, ['course-data-quiz', 'timer', 'proctoring-tool'])
  assert.equal(mergeAssessment(null, null), null)
})

test('the label says what the choice means and leaves a proctored one to the student', () => {
  assert.match(assessmentLine({ kind: 'quiz', proctored: false, signals: ['timer'] }), /graded quiz with a timer.*Review First stops before anything is sent/)
  assert.match(assessmentLine({ kind: 'test', proctored: true, signals: ['proctoring-tool'] }), /proctored — the app leaves it to you/)
})

test("the course's AI-use rule is read from its own words and absent when it has none", () => {
  const syllabus =
    'Grading is by weighted average. Use of generative AI tools such as ChatGPT is permitted for brainstorming but not for any text you submit. Late work loses 10% per day.'
  assert.equal(extractAiUseRule(syllabus), 'Use of generative AI tools such as ChatGPT is permitted for brainstorming but not for any text you submit.')
  assert.equal(extractAiUseRule('Grading is by weighted average. Late work loses 10% per day.'), null)
  assert.ok((extractAiUseRule(`${'AI is banned. '.repeat(100)}`) ?? '').length <= 401)
})

console.log(`PASS (${passed} checks)`)
