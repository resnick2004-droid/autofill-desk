/**
 * A reading's claim the rule distiller lists ("argues that", "in contrast to", a critique) reads as a claim. On a
 * real course's readings (2026-12-20) a claim was listed as its reading's name and the start of its sentence, cut
 * mid-word ("Economics, She Wrote - Barker & Feiner (18 pp): When economi…"), and such titles filled Study's list
 * of ideas. The cue words also caught a section heading, a reference list's
 * entry, a line led by a page number and sentences cut off where a page ended. A practice card shows its idea's
 * title above the question, so a title made of the claim's words must not show the word the card hides (9 of
 * the same course's 29 rule-made cards already did). The text below is made up in the shape of each case. Local
 * only: no window, no network, no model.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { distillSourceDeterministic } from '../../electron/services/autofill/portal/course-model/concept-distill'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { PracticeStore } from '../../electron/services/autofill/portal/study/practice/practice-store'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import type { TestSuite } from './suites'

const READING_TITLE = 'Credit and the Household - Mendes (24 pp)'
const READING = [
  '--- Page 1 ---',
  'Mendes (2004) argues that the household is a site of bargaining, not of shared preferences, and that its members’ fallback positions decide who gets what.',
  'Surveys in four provinces asked wives and husbands separately how each loan was spent.',
  // Two claims that start alike
  'In contrast to the welfare approach, the empowerment approach saw the need to change who holds land and credit within each village.',
  'In contrast to the welfare perspective, a more critical reading of rural credit programmes took hold in the late 1980s.',
  // A claim short enough to be its own title
  'This is in contrast to the unitary model.',
  // A page number glued to the start of a line
  '214 This critique holds that the lenders’ repayment rates hide what the borrowers’ households give up.',
  // A scrap of a page read from its picture
  '\\) argue that the loans are spent by husbands rather than by the women who took them out.',
  // A section's heading, and a numbered one
  'Feminist Critiques of Rural Lending',
  'Lenders report repayment rates above ninety percent in most districts.',
  '3 Critiques of Microcredit Programmes',
  'Microcredit reached millions of women in the 1990s, most of them in South Asia.',
  'Programmes lent to groups of five women who vouched for one another.',
  // A reference list's entry
  'Okafor, Ada (2011) Credit and its discontents: a critique of lending to the poor.',
  // A sentence cut off where the page ended
  'According to Okafor, the strongest critique of microcredit concerns the women who borrow to repay an earlier loan and',
  '--- Page 2 ---',
  // A slide's points: no full stops
  'Microcredit and empowerment',
  '◼ Critique of the welfare approach to rural lending',
  '➔ Lenders argue that group liability replaces collateral',
  '1. Dependency critique: aid ties poor countries to the lenders’ terms',
  // A point that leads into the ones below it
  '• Critics of group lending argue that, in practice:',
  'Group meetings every week',
  'Loans of 50 to 200 dollars'
].join('\n')

const COURSE = 'WGSS 210'
/** Monday 2031-03-03, 09:00 local. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()

/** The word stands whole in the text, case aside. */
const shows = (text: string, word: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text)

export const suite: TestSuite = {
  name: 'claim titles (a reading’s claim is listed by its own words, not its reading’s name and a cut sentence)',
  async run() {
    const drafts = distillSourceDeterministic({ sourceId: 'file:reading', title: READING_TITLE, text: READING })
    const titles = (kind: string): string[] => drafts.filter((d) => d.kind === kind).map((d) => d.title).sort()
    assert.deepEqual(
      titles('argument'),
      [
        'Critique of the welfare approach to rural lending',
        'Dependency critique: aid ties poor countries to the lenders’ terms',
        'In contrast to the welfare approach, the empowerment approach saw the…',
        'In contrast to the welfare perspective, a more critical reading of…',
        'Lenders argue that group liability replaces collateral',
        'Mendes (2004) argues that the household is a site of bargaining, not…',
        'This is in contrast to the unitary model.'
      ],
      'each claim is listed by its own first words, whole words only; a heading, a reference, a scrap, a line led by a page number and a cut-off sentence are not claims'
    )
    assert.deepEqual(titles('concept'), ['Critiques of Microcredit Programmes'], 'a numbered heading the claim words match is still a heading')

    // On Study's practice cards, the idea's title above the question never shows the word the card hides
    const dir = mkdtempSync(join(tmpdir(), 'af-claim-titles-'))
    try {
      const model = new CourseModel(dir)
      const tree: CourseTree = {
        version: 1,
        sourceId: 'canvas',
        courseName: COURSE,
        courseUrl: 'https://lms.test/courses/210',
        readAt: NOW,
        nodes: [
          { id: 'm4', parentId: null, kind: 'module', title: 'Week 4: Credit and the household', order: 0, readable: false },
          { id: 'file:reading', parentId: 'm4', kind: 'file', title: READING_TITLE, order: 0, readable: true }
        ]
      }
      model.tree.saveTree(tree)
      model.tree.saveItem(COURSE, { nodeId: 'file:reading', doc: { text: READING, quality: 'text', kind: 'pdf', byteLength: READING.length } })
      await model.refresh(COURSE)
      const study = new StudyService({ baseDir: dir, model, checklist: () => [], sheetsDir: (c) => join(dir, 'sheets', c), now: () => NOW, renderPdf: async () => null })
      const quiz = await study.practiceQuiz({ course: COURSE, size: 30 })
      const answerOf = new Map(Object.values(new PracticeStore(dir).load(COURSE).units).flatMap((u) => u.items.map((i) => [i.id, i.answer] as const)))
      assert.deepEqual(
        quiz.questions.map((q) => q.conceptTitle).sort(),
        [
          'Critiques of Microcredit Programmes',
          'In contrast to the welfare approach, the empowerment approach saw the…',
          'In contrast to the welfare perspective, a more critical reading of…',
          'Mendes (2004) argues that the household is a site of bargaining, not…'
        ],
        'a claim longer than its title gets a card; a claim that is wholly its own title has nothing left to ask'
      )
      for (const q of quiz.questions) {
        const answer = answerOf.get(q.id)!
        assert.ok(answer && !shows(q.conceptTitle, answer), `“${q.conceptTitle}” above the question does not show its answer “${answer}”`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
