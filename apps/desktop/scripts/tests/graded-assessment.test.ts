/**
 * Non-proctored graded quizzes and tests follow the student's review-or-auto-submit choice; they are
 * detected from course data, then page structure, and labelled before the student picks. The
 * proctored refusal stays. The course's AI-use rule is stored on the task and never blocks.
 */
import assert from 'node:assert/strict'
import { extractAiUseRule, extractAiUseRuleFromPackage } from '../../electron/services/autofill/portal/course/ai-use-rule'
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
  assert.equal(assessmentFromCourseData({ title: 'Week 2 Response', courseDataId: 'assignment:88', handIn: ['text'] }), null)
  assert.equal(assessmentFromCourseData({ title: 'Quiz-style practice set', handIn: ['file'] }), null, 'a title alone does not make it graded')
})

test('page signals are structure: a timer element or a proctoring tool by name; wording alone is not read', () => {
  assert.deepEqual(assessmentFromPage({ title: 'Quiz', documentText: 'Answer all questions', hasTimerElement: true })?.signals, ['timer'])
  const locked = assessmentFromPage({ title: 'Final Exam', documentText: 'This exam requires Respondus LockDown Browser.' })
  assert.equal(locked?.proctored, false, 'a tool name adds a signal; only the delivery engine\'s verdict makes it proctored')
  assert.deepEqual(locked?.signals, ['proctoring-tool'])
  assert.equal(assessmentFromPage({ title: 'Final Exam', documentText: 'This exam is proctored.' }), null, 'the plain word is not read')
  assert.equal(assessmentFromPage({ title: 'Final Exam', documentText: '', proctored: true })?.proctored, true)
  // "There is no time limit" must not turn homework into a timed quiz, and a time limit stated in words is not a signal
  assert.equal(assessmentFromPage({ title: 'Homework 5', documentText: 'There is no time limit. Attempts allowed: 3.' }), null)
  assert.equal(assessmentFromPage({ title: 'Chapter 4 Quiz', documentText: 'Time limit: 45 minutes. Attempts allowed: 1.' }), null)
})

test('the two readings merge and a proctored finding wins', () => {
  const merged = mergeAssessment(assessmentFromCourseData({ title: 'Quiz 1', handIn: ['quiz'] }), assessmentFromPage({ title: 'Quiz 1', documentText: '', hasTimerElement: true, proctored: true }))
  assert.equal(merged?.proctored, true)
  assert.deepEqual(merged?.signals, ['course-data-quiz', 'timer', 'proctoring-tool'])
  assert.equal(mergeAssessment(null, null), null)
})

test('the label says what the choice means and leaves a proctored one to the student', () => {
  assert.match(assessmentLine({ kind: 'quiz', proctored: false, signals: ['timer'] }), /graded quiz or test with a timer.*Review First stops before anything is sent/)
  assert.match(assessmentLine({ kind: 'quiz', proctored: true, signals: ['proctoring-tool'] }), /proctored — the app leaves it to you/)
})

test("the course's AI-use rule is read from the syllabus and instructions, not from a reading", () => {
  const syllabus =
    'Grading is by weighted average. Use of generative AI tools such as ChatGPT is permitted for brainstorming but not for any text you submit. Late work loses 10% per day.'
  assert.equal(extractAiUseRule(syllabus), 'Use of generative AI tools such as ChatGPT is permitted for brainstorming but not for any text you submit.')
  assert.equal(extractAiUseRule('Grading is by weighted average. Late work loses 10% per day.'), null)
  assert.ok((extractAiUseRule(`${'AI is banned. '.repeat(100)}`) ?? '').length <= 401)
  const block = [
    '[Source 1 | instructions] Week 1 Response',
    'Write 300 words.',
    '[Source 2 | reading] The Rise of Machine Learning',
    'ChatGPT changed how essays are graded. Claude and Gemini followed.',
    '[Source 3 | syllabus] Syllabus',
    'Submitting text written by ChatGPT counts as plagiarism.'
  ].join('\n')
  assert.equal(extractAiUseRuleFromPackage(block), 'Submitting text written by ChatGPT counts as plagiarism.')
  assert.equal(extractAiUseRuleFromPackage('[Source 1 | reading] AI history\nChatGPT is a model.'), null)
})

console.log(`PASS (${passed} checks)`)
