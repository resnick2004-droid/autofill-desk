/**
 * A document in which the rule distiller finds nothing else (no definition, claim, heading, formula or example)
 * gives one idea, named by the document. That idea said the document's first 280 characters, and on a real
 * course's documents (2026-12-20) those were a running header (course code | university | professor), a citation
 * printed on every page, a link or digits misread from a page's picture ("CHAPTER 1" then runs of zeros); Study's
 * practice cards hid a word of them, one a run of 93 digits. The idea now says the document's first statement that
 * reads as one, and a document with none gives no idea, so Study shows nothing for it. The text below is made up in
 * the shape of each case. Local only: no window, no network, no model.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { distillSourceDeterministic } from '../../electron/services/autofill/portal/course-model/concept-distill'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { PracticeStore } from '../../electron/services/autofill/portal/study/practice/practice-store'
import { QUIZ_GAP } from '../../electron/services/autofill/portal/study/study-engine'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import type { TestSuite } from './suites'

interface Doc {
  id: string
  title: string
  text: string
  /** What its idea says, and the page it cites; null: it gives no idea. */
  says: { summary: string; page?: number } | null
}

const DOCS: Doc[] = [
  {
    // A slide deck: a running header on its first slide, then points without full stops
    id: 'file:slides',
    title: 'Week 2 Lecture Slides - Land and Labour',
    text: [
      '[[page 1]]',
      'HIST/ECON 250 | Northfield University | Prof. Amara',
      '',
      'Land and',
      'Labour',
      '',
      '[[page 2]]',
      'Why study land?',
      '● Unequal holdings of land between',
      'smallholders and estates',
      '● Wages paid in kind',
      '● Seasonal migration of labourers',
      '● Debts carried from one harvest',
      'to the next',
      '● Rents set by custom'
    ].join('\n'),
    says: { summary: 'Unequal holdings of land between smallholders and estates', page: 2 }
  },
  {
    // A chapter scanned from a book: digits misread from its picture, its authors, an epigraph and its translation
    id: 'file:chapter',
    title: 'Handbook of Land Reform - Osei & Lund (12 pp)',
    text: [
      '[[page 1]]',
      'CHAPTER 1',
      '',
      '0800000000 000000000000080006060000005000800000280000080000080000008000',
      '',
      'INTRODUCTION,',
      'OR WHY THIS HANDBOOK?',
      '',
      '086000500005 0000000005R0000 550008 0R300000080 0000000800800',
      '',
      'KWAME OSEI',
      'AND HANNE LUND',
      '',
      'Tierra y libertad. La tierra es de quien la trabaja.',
      '(Land and liberty. The land belongs to the ones who work it.)',
      '',
      '— Emiliano Zapata',
      '',
      'Reform programmes are usually judged by how much land changed hands, and much less often by',
      'who kept it a decade later. This handbook asks the second question of each case it gathers.'
    ].join('\n'),
    says: { summary: 'Reform programmes are usually judged by how much land changed hands, and much less often by who kept it a decade later.', page: 1 }
  },
  {
    // An article whose first lines are its links (one without its scheme), its journal's line and its author's email
    id: 'file:article',
    title: 'Commons and Enclosure - Brandt (2020)',
    text: [
      'https://doi.org/10.1177/1473000000000000',
      'Land Studies 2020, Vol. 7(2) 101 118 © The Author(s) 2020 Article reuse guidelines: publisher.example.com/reuse-terms DOI: 10.1177/1473000000000000',
      'Corresponding author: Lena Brandt, Department of Geography, Northfield University, 12 Mill Road, Northfield, USA.',
      'Email: lbrandt@northfield.example.edu',
      'Terms for reusing this article are given at publisher.example.com/reuse-terms for all of its readers.',
      'Published online on 12 May 2020 at https://journals.example.org with open access for all of its readers.',
      '',
      'Enclosure is usually told as a story of fences and sheep. This essay follows the commons that were never enclosed, and asks what the households that kept them did differently.'
    ].join('\n'),
    says: { summary: 'Enclosure is usually told as a story of fences and sheep.' }
  },
  {
    // An excerpt that starts in the middle of a sentence begun on a page it leaves out
    id: 'file:excerpt',
    title: 'Market Towns, excerpt - Dube (6 pp)',
    text: [
      'bars along the levee were packed with traders and county clerks that spring.',
      'One day, I walked from the grain market to the river landing along the old road.'
    ].join('\n'),
    says: { summary: 'One day, I walked from the grain market to the river landing along the old road.' }
  },
  {
    // A chapter whose pages were read as nothing but the citation and the lines printed at the foot of each of them
    id: 'file:ebook',
    title: 'Land and Power, ch. 3 - Mensah (20 pp)',
    text: [1, 2, 3]
      .flatMap((n) => [
        `[[page ${n}]]`,
        'Mensah, Ama, and Boateng, Kofi. Land and Power : Tenure, Credit and Households in West Africa. Accra, GH: Volta University Press, 2011. ProQuest Ebook Central.',
        'Created from nlib on 2016-03-02 10:41:07.',
        'Copyright © 2011. Volta University Press. All rights reserved.'
      ])
      .join('\n'),
    says: null
  },
  {
    // A handout read from a picture that came out as marks and letters spaced apart
    id: 'file:scan',
    title: 'Land tenure handout (scan)',
    text: [
      "''W'Du teigaw fXhhaw JIKW _ ?wE-J ? -- ' - --,Eg -f' gl Y,' -=-n?'",
      "D: •,X ' Du _x -- --wS X- gl Yx --, SE xo -,-o:'w do:Ehh uu.",
      "I--,I'--UZ ,--' h, -- h-- ,S ''ii-- ul' ',J-- ,h '--'L' ,--',Lv",
      'W h o  o w n s  t h e  f i e l d s  a n d  w h o  w o r k s  t h e m ?'
    ].join('\n'),
    says: null
  }
]

const COURSE = 'HIST 250'
/** Monday 2031-03-03, 09:00 local. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()

export const suite: TestSuite = {
  name: 'source idea (a document with nothing else found says its first statement, not its header, citation, link or misread digits)',
  async run() {
    for (const doc of DOCS) {
      const drafts = distillSourceDeterministic({ sourceId: doc.id, title: doc.title, text: doc.text })
      assert.deepEqual(
        drafts.map((d) => ({ kind: d.kind, title: d.title, summary: d.summary, page: d.page })),
        doc.says ? [{ kind: 'concept', title: doc.title, summary: doc.says.summary, page: doc.says.page }] : [],
        `${doc.title}: ${doc.says ? 'its idea says its first statement' : 'no statement reads as one, so it gives no idea'}`
      )
    }

    // Study lists an idea only for the documents with a statement, and its practice card asks that statement
    const dir = mkdtempSync(join(tmpdir(), 'af-source-idea-'))
    try {
      const model = new CourseModel(dir)
      const tree: CourseTree = {
        version: 1,
        sourceId: 'canvas',
        courseName: COURSE,
        courseUrl: 'https://lms.test/courses/250',
        readAt: NOW,
        nodes: [
          { id: 'm2', parentId: null, kind: 'module', title: 'Week 2: Land and labour', order: 0, readable: false },
          ...DOCS.map((d, i) => ({ id: d.id, parentId: 'm2', kind: 'file' as const, title: d.title, order: i, readable: true }))
        ]
      }
      model.tree.saveTree(tree)
      for (const d of DOCS) model.tree.saveItem(COURSE, { nodeId: d.id, doc: { text: d.text, quality: 'text', kind: 'pdf', byteLength: d.text.length } })
      await model.refresh(COURSE)
      const study = new StudyService({ baseDir: dir, model, checklist: () => [], sheetsDir: (c) => join(dir, 'sheets', c), now: () => NOW, renderPdf: async () => null })
      const view = await study.practice(COURSE)
      const withIdea = DOCS.filter((d) => d.says)
      assert.deepEqual(view.concepts.map((c) => c.title).sort(), withIdea.map((d) => d.title).sort(), 'the e-book’s citation pages and the misread scan give no idea')

      const items = Object.values(new PracticeStore(dir).load(COURSE).units).flatMap((u) => u.items)
      assert.deepEqual(items.map((i) => i.sourceTitle).sort(), withIdea.map((d) => d.title).sort(), 'one practice card for each idea')
      for (const item of items) {
        const doc = withIdea.find((d) => d.title === item.sourceTitle)!
        assert.equal(item.stem.split(QUIZ_GAP).join(item.answer), doc.says!.summary, `${doc.title}: the card asks its first statement`)
        assert.match(item.answer, /^\p{L}+$/u, `${doc.title}: the card hides a word, not digits or marks`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
