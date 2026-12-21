/**
 * Every question and card a student is shown quotes its source word for word (the owner's bar for study
 * practice: 100% of anchors found in their source). Found by recording a real model's questions
 * (2026-12-20): an anchor cut for length ended in "…", which is not in any source; a heading was joined to a
 * line the source keeps apart; and a writer shown 36,000 characters read only the front of a chapter.
 * Each case below is a made-up passage shaped like the ones that failed.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { distillSourceDeterministic, verbatimAnchor } from '../../electron/services/autofill/portal/course-model/concept-distill'
import { checkDrafts } from '../../electron/services/autofill/portal/study/practice/question-check'
import { createPracticeWriter, shares, WRITER_READ_CHARS } from '../../electron/services/autofill/portal/study/practice/question-writer'
import { buildQuiz, statedQuizLength } from '../../electron/services/autofill/portal/study/practice/practice-session'
import { hasUnreadRun } from '../../electron/services/autofill/portal/study/practice/unit-practice'
import type { PracticeDraft, PracticeItem } from '../../electron/services/autofill/portal/study/practice/practice-types'
import type { TestSuite } from './suites'

const squash = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ')
const found = (source: string, anchor: string | undefined): boolean => Boolean(anchor) && squash(source).includes(squash(anchor as string))

/** One definition that runs past the 130 characters a rule-made anchor may take, wrapped as a PDF wraps it. */
const LONG_DEFINITION =
  'Elasticity: the percentage change in the quantity demanded of a good or service divided by the percentage change in its price, so that\nthe measure does not depend on the units the good is sold in or the currency its price is stated in.'
const SOURCE = ['--- Page 1 ---', LONG_DEFINITION, 'Price Controls', 'Figure 4.2 A price ceiling lies below the market price and a floor above it.', 'A price ceiling keeps the price of a good below the level the market would set.'].join('\n')

function anchorCases(): void {
  const s = squash(SOURCE)
  // A cut anchor is a shorter quote, never a quote ending in "…"
  const cut = verbatimAnchor(s, LONG_DEFINITION.replace(/\n/g, ' '), 130)!
  assert.ok(cut.length <= 130 && !cut.includes('…') && found(SOURCE, cut), `cut anchor: ${cut}`)
  assert.ok(cut.startsWith('Elasticity: the percentage change in the quantity demanded'))
  // Words the source does not hold side by side are not joined: the heading stays, the unrelated line goes
  assert.equal(verbatimAnchor(s, 'Price Controls A price ceiling keeps the price of a good below the level', 130), 'Price Controls')
  // Nothing of 12 characters stands in the source: no anchor
  assert.equal(verbatimAnchor(s, 'A claim the source never makes', 130), undefined)
  assert.equal(verbatimAnchor(s, 'Price', 130), undefined)

  // The rule-made entries of a source anchor to words it holds
  const drafts = distillSourceDeterministic({ sourceId: 's1', title: 'Chapter 4', text: SOURCE })
  assert.ok(drafts.length > 0)
  for (const d of drafts) assert.ok(d.anchor === undefined || found(SOURCE, d.anchor), `rule anchor not in source: ${d.anchor}`)
  assert.ok(drafts.some((d) => d.anchor?.startsWith('Elasticity: the percentage change')), 'the long definition keeps an anchor')

  // A model's question whose quote is 200 characters is kept with a quote of at most 140 that the source holds
  const quote = LONG_DEFINITION.replace(/\n/g, ' ').slice(0, 200)
  const draft: PracticeDraft = { conceptId: 'c1', sourceId: 's1', anchor: quote, format: 'true-false', answer: 'true', stem: 'Elasticity is a percentage change in quantity demanded divided by a percentage change in price.', explanation: 'Stated in the chapter.' }
  const checked = checkDrafts([draft], { courseKey: 'k', unitKey: 'u', sources: new Map([['s1', { title: 'Chapter 4', text: SOURCE }]]), conceptIds: new Set(['c1']) })
  assert.equal(checked.items.length, 1)
  assert.ok(checked.items[0].anchor.length <= 140 && !checked.items[0].anchor.includes('…') && found(SOURCE, checked.items[0].anchor))
}

function questionShapeCases(): void {
  const sources = new Map([['s1', { title: 'Chapter 4', text: SOURCE }]])
  const ctx = { courseKey: 'k', unitKey: 'u', sources, conceptIds: new Set(['c1']) }
  const anchor = 'A price ceiling keeps the price of a good below the level the market would set.'
  const tf = (stem: string): PracticeDraft => ({ conceptId: 'c1', sourceId: 's1', anchor, format: 'true-false', answer: 'true', stem, explanation: 'Stated in the chapter.' })
  // Recorded from a real model: a true-false item asked as a question has no true or false to give
  assert.equal(checkDrafts([tf('Does a price ceiling keep the price of a good below the market level?')], ctx).droppedOther, 1)
  assert.equal(checkDrafts([tf('A price ceiling keeps the price of a good below the level the market would set.')], ctx).items.length, 1)

  // A scan's unread words ("xxxx", "???") are no text to hide a word of; a real line is
  assert.equal(hasUnreadRun('These cases show we need to assess the morality xxxx when to use moral, when to use ethical???'), true)
  assert.equal(hasUnreadRun('A price ceiling keeps the price of a good below the level the market would set.'), false)
}

function quizOrderCases(): void {
  const item = (id: string, conceptId: string, format: PracticeItem['format']): PracticeItem => ({ id, unitKey: 'u', conceptId, format, stem: `Question ${id}`, answer: 'a', explanation: 'e', sourceId: 's1', sourceTitle: 'Chapter 4', anchor: 'A price ceiling keeps the price of a good below', madeBy: 'model' })
  // Two unseen questions on one concept: the one marked at once comes first, however the ids sort
  const items = [item('a-written', 'c1', 'short-answer'), item('b-choice', 'c1', 'multiple-choice')]
  const picks = buildQuiz({ items, data: { version: 1, units: {}, cards: {}, log: [], applied: [] }, conceptIds: ['c1'], nowMs: 0, size: 1 })
  assert.deepEqual(picks.map((p) => p.item.id), ['b-choice'])
}

function shareCases(): void {
  // A short source is read whole and its unused share goes to the long ones
  assert.deepEqual(shares([2_000, 500_000, 500_000], 120_000), [2_000, 59_000, 59_000])
  assert.deepEqual(shares([10, 20], 120_000), [10, 20])
  assert.ok(shares([300_000], WRITER_READ_CHARS)[0] === WRITER_READ_CHARS)
}

async function writerReadsLateInTheChapter(): Promise<void> {
  const late = 'The late marker: cross-price elasticity measures how the demand for one good responds to the price of another.'
  const chapter = `${'Filler about markets and prices. '.repeat(3_000)}${late}`
  assert.ok(chapter.indexOf('late marker') > 90_000, 'the marker is far into the chapter')
  let sent = ''
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      sent = Buffer.concat(chunks).toString('utf8')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ testLengthWords: 'Eight questions', testQuestions: 8, questions: [] }) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as { port: number }).port
  const ctl = new AbortController()
  type Drafts = Awaited<ReturnType<ReturnType<typeof createPracticeWriter>>>
  let drafts: Drafts = null
  let none: Drafts = null
  try {
    const write = createPracticeWriter({ apiKey: 'AIzaScriptedKeyForTests', signal: ctl.signal, pauseOnRateLimit: false, endpointOverride: { gemini: `http://127.0.0.1:${port}` } })
    const ask = (testAbout: string) => write({ unitTitle: 'Elasticity', sources: [{ id: 's1', title: 'Chapter 5', text: chapter }, { id: 's2', title: 'Slides', text: 'Elasticity slides.' }], concepts: [{ id: 'c1', title: 'Cross-price elasticity' }], testAbout })
    drafts = await ask('Quiz 2. Eight questions. You have 30 minutes.')
    none = await ask('Quiz 2. Access it here.')
  } finally {
    ctl.abort()
    await new Promise<void>((r) => srv.close(() => r()))
  }
  // A test that says "Eight questions" is practised at eight, not at the course's usual ten
  assert.equal(drafts?.testQuestions, 8)
  assert.equal(statedQuizLength([{ testQuestions: 8 }, {}]), 8)
  // A number the description does not state (the model repeating how many it was asked for) is ignored
  assert.equal(none?.testQuestions, undefined)
  assert.equal(statedQuizLength([{}, {}]), undefined)
  assert.ok(sent.includes('The late marker'), 'the model is shown the end of a 100,000-character chapter')
}

export const suite: TestSuite = {
  name: 'study anchors (quotes found word for word, writer reads the whole chapter)',
  async run() {
    anchorCases()
    questionShapeCases()
    shareCases()
    quizOrderCases()
    await writerReadsLateInTheChapter()
  }
}
