/**
 * The study eval (NOT-2 part proof-metrics): anchors found in their source at 100%, the answer key right,
 * the exam's concepts covered, the drop rate for a missing anchor reported, and no model call leaving the
 * run. The scorer is read with typed facts; the runner is run on the invented case, whose cassette holds four
 * sound questions and four the checks must drop, so every number below is worked out from that list.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatStudyReport, loadStudyCases, scoreStudyCase, studyRequestHash, summarizeStudy, type StudyEvalCase, type StudyQuestionFact, type StudyRunFacts } from '../../electron/services/autofill/eval/study-eval'
import { runStudyCase } from '../../electron/services/autofill/eval/study-run'
import { SYNTHETIC_STUDY_ID, writeSyntheticStudy } from '../eval/synthetic-study'
import type { TestSuite } from './suites'

const SOURCE = 'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded. Qd = 120 - 4P'
const CASE: StudyEvalCase = {
  id: 'c1',
  course: 'ECON 210',
  units: [{ title: 'U1', sources: [{ title: 'S', text: SOURCE }] }],
  exam: { title: 'Midterm', expectedConcepts: ['Equilibrium', 'Demand line'] },
  answerKey: [
    { anchor: 'the price at which the quantity supplied equals the quantity demanded', answer: 'Equilibrium price' },
    { anchor: 'Qd = 120 - 4P', answer: '80' }
  ]
}
const q = (over: Partial<StudyQuestionFact>): StudyQuestionFact => ({ id: 'q', madeBy: 'model', format: 'multiple-choice', anchor: 'the price at which the quantity supplied equals the quantity demanded', sourceText: SOURCE, answer: 'Equilibrium price', ...over })
const facts = (over: Partial<StudyRunFacts>): StudyRunFacts => ({ questions: [q({}), q({ id: 'n', format: 'numeric', anchor: 'Qd = 120 - 4P', answer: '80.0' })], quizConcepts: ['Equilibrium Price', 'Demand line'], written: 8, droppedNoAnchor: 1, droppedOther: 3, writerRequests: 1, cassetteMisses: 0, liveCalls: 0, ...over })

function scorerCases(): void {
  const ok = scoreStudyCase(CASE, facts({}))
  assert.deepEqual([ok.pass, ok.anchorsFound, ok.keyed, ok.keyedRight, ok.conceptsCovered], [true, 2, 2, 2, 2], 'a numeric answer reads as a number: 80.0 is 80')
  assert.equal(ok.dropRate, 1 / 8)

  // Each way a question can be unsound fails its own measure
  const quoteNotThere = scoreStudyCase(CASE, facts({ questions: [q({ anchor: 'the price a monopolist sets by marginal revenue' })] }))
  assert.ok(quoteNotThere.failures.includes('anchor-missing'))
  const sourceGone = scoreStudyCase(CASE, facts({ questions: [q({ sourceText: '' })] }))
  assert.ok(sourceGone.failures.includes('anchor-missing'))
  const wrongKey = scoreStudyCase(CASE, facts({ questions: [q({ answer: 'Sunk price' })] }))
  assert.deepEqual([wrongKey.failures.includes('answer-wrong'), wrongKey.keyed, wrongKey.keyedRight], [true, 1, 0])
  const noTopic = scoreStudyCase(CASE, facts({ quizConcepts: ['Equilibrium Price'] }))
  assert.deepEqual([noTopic.failures.includes('topic-uncovered'), noTopic.uncovered], [true, ['Demand line']])
  // NOT-89: a short answer that is the term a question asks for covers that term's topic, as a right choice does
  // (a real Quiz #4 question asked which step applies the normal distribution to a binomial: the correction for continuity)
  const termAsked = scoreStudyCase(CASE, facts({ quizConcepts: ['Market'], questions: [q({ format: 'short-answer', stem: 'What price makes the quantity supplied match the quantity demanded?', answer: 'The equilibrium price' })] }))
  assert.deepEqual([termAsked.uncovered, termAsked.keyedRight], [['Demand line'], 1])
  // NOT-94: a model question with no key entry fails the case, so a re-recording cannot leave the answer check empty
  const newFact = { anchor: 'Qs = 20 + 6P', sourceText: `${SOURCE} Qs = 20 + 6P`, answer: '5' }
  const unkeyedQ = scoreStudyCase(CASE, facts({ questions: [q({}), q({ id: 'u', ...newFact })] }))
  assert.deepEqual([unkeyedQ.unkeyed, unkeyedQ.failures], [1, ['answer-unkeyed']])
  assert.equal(scoreStudyCase(CASE, facts({ questions: [q({}), q({ id: 'r', madeBy: 'rules', ...newFact })] })).unkeyed, 0, 'a rule-made card needs no key')
  assert.ok(scoreStudyCase(CASE, facts({ cassetteMisses: 1 })).failures.includes('cassette-miss'))
  assert.ok(scoreStudyCase(CASE, facts({ liveCalls: 1 })).failures.includes('live-model-call'))
  assert.ok(scoreStudyCase(CASE, facts({ questions: [q({ madeBy: 'rules' })] })).failures.includes('no-model-questions'), 'rule-made cards alone are not the model’s practice')

  // A written answer is right when it holds the key's words
  const written = { ...CASE, answerKey: [{ anchor: 'Qd = 120 - 4P', answer: 'falls from 80 to 72' }] }
  const w = (answer: string): boolean => scoreStudyCase(written, facts({ questions: [q({ format: 'short-answer', anchor: 'Qd = 120 - 4P', answer })] })).failures.includes('answer-wrong')
  assert.equal(w('It falls from 80 to 72 units'), false)
  assert.equal(w('It rises'), true)

  const sum = summarizeStudy([ok, quoteNotThere])
  assert.deepEqual([sum.cases, sum.pass, sum.written, sum.droppedNoAnchor, sum.dropRate], [2, 1, 16, 2, 1 / 8])
  assert.match(formatStudyReport(sum), /dropped for a missing anchor\s+2\/16\s+12\.5%/)
}

export const suite: TestSuite = {
  name: 'study eval (anchors, answer key, exam coverage, drop rate, offline replay)',
  async run() {
    scorerCases()
    const dir = mkdtempSync(join(tmpdir(), 'af-study-eval-'))
    try {
      const id = await writeSyntheticStudy(dir)
      assert.equal(id, SYNTHETIC_STUDY_ID)
      const loaded = loadStudyCases(dir)
      assert.deepEqual(loaded.problems, [])
      assert.equal(loaded.cases.length, 1)
      assert.equal(loadStudyCases(dir, ['nothing-like-this']).cases.length, 0)
      const { case: c, cassette } = loaded.cases[0]

      // Replay: the cassette's eight questions, four kept; the invented quote is the one dropped for a missing anchor
      const run = await runStudyCase(c, cassette)
      const r = run.result
      assert.deepEqual(r.failures, [])
      assert.deepEqual([r.questions, r.modelQuestions, r.anchorsFound, r.written, r.droppedNoAnchor, r.droppedOther], [4, 4, 4, 8, 1, 3])
      assert.deepEqual([r.keyed, r.keyedRight, r.conceptsCovered, r.conceptsExpected], [4, 4, 4, 4])
      assert.equal(r.dropRate, 1 / 8)
      assert.deepEqual([r.writerRequests, r.cassetteMisses, r.liveCalls], [1, 0, 0])

      // A cassette with no answer for the request: nothing reaches a model, the miss is counted and the case fails
      const empty = await runStudyCase(c, { version: 1, entries: {} })
      assert.ok(empty.result.failures.includes('cassette-miss') && empty.result.failures.includes('no-model-questions'))
      assert.equal(empty.result.liveCalls, 0)

      // A case whose key says otherwise fails on the answer, not on anything else
      const wrongKey = await runStudyCase({ ...c, answerKey: c.answerKey.map((k) => (k.answer === '80' ? { ...k, answer: '90' } : k)) }, cassette)
      assert.deepEqual(wrongKey.result.failures, ['answer-wrong'])
      const unseen = await runStudyCase({ ...c, exam: { ...c.exam, expectedConcepts: [...c.exam.expectedConcepts, 'Elasticity'] } }, cassette)
      assert.deepEqual([unseen.result.failures, unseen.result.uncovered], [['topic-uncovered'], ['Elasticity']])

      // Recording: a request the cassette lacks goes to the stand-in "model", is saved under its request, and then replays with no live call
      const seen: string[] = []
      const rec = await runStudyCase(c, { version: 1, entries: {} }, {
        live: async (req) => {
          seen.push(studyRequestHash(req))
          return { text: cassette.fixed!, provider: 'gemini', model: 'scripted', usedBackup: false }
        }
      })
      assert.deepEqual([rec.result.liveCalls, rec.result.failures], [2, ['live-model-call']], 'a recording run is not a standing measure: its live calls (the model reading the one source, then the writer) are flagged and nothing else fails')
      assert.deepEqual(Object.keys(rec.cassette.entries), seen, 'the answer is saved under the hash of the request that asked for it')
      const replay = await runStudyCase(c, rec.cassette)
      assert.deepEqual([replay.result.liveCalls, replay.result.cassetteMisses, replay.result.failures], [0, 0, []])

      // A set with no key or no expected concepts is reported, not scored as empty passes
      const sheetless = join(dir, '_study', 'no-key')
      mkdirSync(sheetless, { recursive: true })
      writeFileSync(join(sheetless, 'study-case.json'), JSON.stringify({ ...c, id: 'no-key', answerKey: [] }))
      const problems = loadStudyCases(dir, ['no-key']).problems
      assert.equal(problems.length, 1)
      assert.match(problems[0], /no answer key/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
