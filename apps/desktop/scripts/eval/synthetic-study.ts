/**
 * The invented study case for `npm run eval -- --synthetic` (regression guard, not proof the study
 * product works): one economics unit, a model's answer holding four sound questions and four that must be
 * dropped (one with an invented quote), and the sheet that says what is right. Written in the private
 * set's layout (eval/study-eval.ts) so the whole study path runs offline.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { STUDY_CASES_DIR, type StudyCassette, type StudyEvalCase } from '../../electron/services/autofill/eval/study-eval'
import { studyConceptsOf } from '../../electron/services/autofill/eval/study-run'
import type { PracticeDraft } from '../../electron/services/autofill/portal/study/practice/practice-types'

/** A draft as the writer's schema has the model send it: the pick of a multiple-choice or true/false question is a choice number or a boolean, never the answer text. */
export function asWriterReply(d: PracticeDraft): Record<string, unknown> {
  const { answer, ...rest } = d
  if (d.format === 'multiple-choice') return { ...rest, correctChoice: (d.choices ?? []).indexOf(answer ?? '') }
  if (d.format === 'true-false') return { ...rest, isTrue: answer === 'true' }
  return { ...rest, answer }
}

const UNIT_TEXT = [
  '--- Page 1 ---',
  'Demand Schedule: a table that lists the quantity buyers choose at each price of a good.',
  'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.',
  'Qd = 120 - 4P',
  'Example: when the price rises from 10 to 12, the quantity demanded falls from 80 to 72 units.'
].join('\n')

export const SYNTHETIC_STUDY_ID = 'syn-econ-midterm'

export async function writeSyntheticStudy(root: string): Promise<string> {
  const base: StudyEvalCase = {
    id: SYNTHETIC_STUDY_ID,
    course: 'ECON 210',
    units: [{ title: 'Unit 1: Supply and Demand', sources: [{ title: 'Unit 1 slides', text: UNIT_TEXT }] }],
    exam: { title: 'Midterm exam: multiple choice and short answer', expectedConcepts: ['Equilibrium', 'Demand Schedule', 'Qd', 'when the price rises'] },
    answerKey: [
      { anchor: 'the price at which the quantity supplied equals the quantity demanded', answer: 'Equilibrium price' },
      { anchor: 'a table that lists the quantity buyers choose at each price of a good', answer: 'true' },
      { anchor: 'Qd = 120 - 4P', answer: '80' },
      { anchor: 'the quantity demanded falls from 80 to 72 units', answer: 'falls from 80 to 72' }
    ],
    notes: 'Invented. Four sound questions, four that must be dropped.'
  }
  const concepts = await studyConceptsOf(base)
  const idOf = (t: string): string => {
    const found = concepts.find((e) => e.title.toLowerCase().includes(t.toLowerCase()))
    if (!found) throw new Error(`synthetic study case: no concept called "${t}"`)
    return found.id
  }
  const src = 'file:u0s0'
  const eq = 'the price at which the quantity supplied equals the quantity demanded'
  const drafts: PracticeDraft[] = [
    { conceptId: idOf('Equilibrium'), sourceId: src, anchor: eq, format: 'multiple-choice', answer: 'Equilibrium price', stem: 'Which price makes the quantity supplied equal the quantity demanded?', choices: ['Equilibrium price', 'Sunk price', 'Reserve price', 'Ceiling price'], explanation: 'The course defines it as the price at which supply equals demand.' },
    { conceptId: idOf('Demand Schedule'), sourceId: src, anchor: 'a table that lists the quantity buyers choose at each price of a good', format: 'true-false', answer: 'true', stem: 'A demand schedule lists the quantity buyers choose at each price of a good.', explanation: 'It is a table of quantity against price.' },
    { conceptId: idOf('Qd'), sourceId: src, anchor: 'Qd = 120 - 4P', format: 'numeric', answer: '80', expression: '120 - 4*10', stem: 'Under Qd = 120 - 4P, what quantity is demanded at a price of 10?', explanation: 'Put P = 10 into the demand line.' },
    { conceptId: idOf('when the price rises'), sourceId: src, anchor: 'the quantity demanded falls from 80 to 72 units', format: 'short-answer', answer: 'It falls from 80 to 72 units', stem: 'What happens to the quantity demanded when the price rises from 10 to 12?', explanation: 'The course example shows it falling from 80 to 72 units.' },
    { conceptId: idOf('Equilibrium'), sourceId: src, anchor: 'the price where a monopolist sets marginal revenue equal to marginal cost', format: 'multiple-choice', answer: 'Monopoly price', stem: 'Which price does a monopolist choose?', choices: ['Monopoly price', 'Equilibrium price', 'Sunk price'], explanation: 'Invented quote.' },
    { conceptId: idOf('Equilibrium'), sourceId: src, anchor: eq, format: 'multiple-choice', answer: 'Market clearing', stem: 'What is the price at which supply equals demand called?', choices: ['Equilibrium price', 'Sunk price', 'Reserve price'], explanation: 'The answer is not among the choices.' },
    { conceptId: idOf('Equilibrium'), sourceId: src, anchor: eq, format: 'multiple-choice', answer: 'Marginal revenue', stem: 'Which quantity equals the quantity supplied at equilibrium?', choices: ['Marginal revenue', 'Quantity demanded', 'Sunk cost'], explanation: 'The quoted passage does not say this.' },
    { conceptId: idOf('Qd'), sourceId: src, anchor: 'Qd = 120 - 4P', format: 'numeric', answer: '90', expression: '120 - 4*10', stem: 'Under Qd = 120 - 4P, what quantity is demanded at a price of 10 (wrong sum)?', explanation: 'The answer disagrees with its own expression.' }
  ]
  const cassette: StudyCassette = { version: 1, entries: {}, fixed: JSON.stringify({ questions: drafts.map(asWriterReply) }) }
  const dir = join(root, STUDY_CASES_DIR, SYNTHETIC_STUDY_ID)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'study-case.json'), JSON.stringify(base, null, 2))
  writeFileSync(join(dir, 'cassette.json'), JSON.stringify(cassette, null, 2))
  return SYNTHETIC_STUDY_ID
}
