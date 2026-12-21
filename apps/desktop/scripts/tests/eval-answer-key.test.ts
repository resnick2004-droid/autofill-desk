/**
 * Homework answer key (eval/answer-key.ts). Intent: score the app's online-homework answers against
 * the answers saved on the graded page (the captain's ask for a homework grader). Controls and
 * points are copied from the saved ECON 321 chapter 3 page: question 1 earned 3/3, question 17 earned
 * nothing. No network.
 */
import assert from 'node:assert/strict'
import { appChoices, buildAnswerKey, fullCreditQuestions, keySheet, scoreAppAgainstKey, type SavedControl } from '../../electron/services/autofill/eval/answer-key'
import type { TestSuite } from './suites'

const radio = (name: string, label: string, checked: boolean): SavedControl => ({ type: 'radio', name, label, checked })
const group = (name: string, labels: string[], pick: number | null): SavedControl[] => labels.map((l, i) => radio(name, l, i === pick))

const PAGE = `
 Question
 Points
 3 / 3
 – / 2
 1.
 [3 / 3 Points] 
 Details My Notes 
 (a) Which average represents the middle value of a data distribution? 
 17.
 [– / 2 Points] 
 Details My Notes 
 (a) If a data set has mean 70 and standard deviation 5, is 80 a suspect outlier?
 18.
 [9 / 9 Points] 
`
const AVERAGES = ['mode', 'median', 'mean']
const OUTLIER = ['No, since 80 is more than 2.5 standard deviations above the mean.', 'Yes, since 80 is more than 2.5 standard deviations above the mean.']
const CONTROLS: SavedControl[] = [
  ...group('RC_4029023_0_0_4033577', AVERAGES, 1),
  ...group('RC_4029023_0_1_4033577', AVERAGES, 0),
  ...group('RC_4029023_16_0_4033577', OUTLIER, 1)
]

export const suite: TestSuite = {
  name: 'Homework answer key (full-credit questions give the key; app answers scored against it)',
  run: async (ctx) => {
    ctx.step?.('only questions that earned full points are keyed')
    assert.deepEqual([...fullCreditQuestions(PAGE)].sort((a, b) => a - b), [1, 18])
    const key = buildAnswerKey(CONTROLS, PAGE)
    assert.deepEqual(
      key.map((k) => [k.question, k.part, k.correct]),
      [
        [1, 1, [1]],
        [1, 2, [0]],
        [17, 1, []]
      ],
      'question 17 lost its points, so what was ticked is not a key'
    )
    assert.equal(keySheet(key), 'Question 1, part 1: median\nQuestion 1, part 2: mode')

    ctx.step?.('app answers are read from its check actions and compared by group')
    const choices = appChoices([
      { id: 'af_1', action: 'check', value: 'af_1_1' },
      { id: 'af_2', action: 'check', value: 'af_2_2' },
      { id: 'af_3', action: 'check', value: 'af_3_0' },
      { id: 'af_9', action: 'type', value: 'ignored' }
    ])
    assert.deepEqual([...choices], [[0, 1], [1, 2], [2, 0]])
    const score = scoreAppAgainstKey(key, choices)
    assert.deepEqual({ keyed: score.keyed, answered: score.answered, correct: score.correct }, { keyed: 2, answered: 3, correct: 1 })
    assert.deepEqual(score.missed, [{ question: 1, part: 2, wanted: 'mode', got: 'mean' }])
    const blank = scoreAppAgainstKey(key, new Map())
    assert.equal(blank.correct, 0)
    assert.equal(blank.missed[0].got, null, 'an unanswered keyed part counts as missed')
  }
}
