/**
 * Relevance by meaning (portal/fallback/relevance-ranker.ts): a cheap model re-orders and narrows the course
 * material the rules allowed — what to open and what to send to the writer. Fake rankers only:
 * zero network/API use. Covers the prompt, the answer parser, the fallback guarantees (no key,
 * failure, timeout, budget, unusable picks → rule order), the safety filter on table-of-contents
 * entries, and the "no shared words" case word overlap can't solve.
 */
import assert from 'node:assert/strict'
import {
  askRelevanceRanker,
  composeAssignmentPackage,
  buildRelevancePrompt,
  courseOutlineFrom,
  MAX_RANKING_CALLS_PER_RUN,
  mergeRanked,
  navEntryCandidates,
  orderChosenPackage,
  packageCandidates,
  packageCandidateView,
  parseRelevanceChoice,
  spreadAcrossTerm,
  type RelevanceRanker,
  type RelevanceRequest
} from '../../electron/services/autofill/portal/fallback/relevance-ranker'
import type { CourseContextSnippet } from '../../electron/services/autofill/portal/course/course-context-store'
import { isAdministrativeSource } from '../../electron/services/autofill/portal/course/course-span'
import {
  applyReferenceCheck,
  courseMaterialCitations,
  referencesRequired,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import type { TestSuite } from './suites'

const snip = (id: string, title: string, sourceKind: CourseContextSnippet['sourceKind'], excerpt: string, fetchedAt = 1): CourseContextSnippet => ({
  id,
  courseKey: 'econ 101',
  courseName: 'ECON 101',
  title,
  sourceKind,
  excerpt,
  keywords: [],
  fetchedAt
})

const SAVED: CourseContextSnippet[] = [
  snip('s-syl', 'ECON 101 Syllabus', 'syllabus', 'Course schedule\nWeek 2 Supply and demand\nWeek 7 Market failure: externalities and public goods\nWeek 11 Monetary policy\nLearning objectives: explain why markets fail and how policy responds.\nOffice hours by appointment.', 5),
  snip('s-w2', 'Week 2: Supply and Demand', 'lecture', 'Demand curves slope downward; equilibrium price clears the market.', 2),
  snip('s-w7', 'Week 7: Externalities', 'lecture', 'A negative externality is a cost borne by third parties, such as a factory dumping waste into a river. A Pigouvian tax can correct it.', 3),
  snip('s-w11', 'Week 11: Monetary Policy', 'lecture', 'The central bank sets the policy rate; open market operations change the money supply.', 4),
  snip('s-todo', 'Week 7 To-Do List', 'page', 'Read chapter 10. Complete the quiz. Post in the discussion.', 6)
]

const baseReq = (over: Partial<RelevanceRequest> = {}): RelevanceRequest => ({
  purpose: 'package',
  assignmentTitle: 'Discussion: Pollution',
  prompt: 'A paper mill upstream is polluting the river that a fishing town depends on. Should the government step in? Explain using course concepts.',
  courseWide: false,
  candidates: packageCandidates(SAVED, false).map(packageCandidateView),
  want: 2,
  signal: new AbortController().signal,
  ...over
})

function promptCase(): void {
  const req = baseReq({ courseOutline: courseOutlineFrom(SAVED) })
  const { systemInstruction, promptText, shown } = buildRelevancePrompt(req)
  assert.equal(shown.length, SAVED.length)
  assert.match(systemInstruction, /meaning, not by shared words/)
  assert.match(systemInstruction, /at most 2/)
  assert.match(promptText, /^Assignment: Discussion: Pollution/)
  assert.match(promptText, /Course outline \(from the syllabus\): .*Week 7 Market failure/)
  assert.match(promptText, /\n1\. .+\n2\. .+/)
  const outlineLine = promptText.split('\n').find((l) => l.startsWith('Course outline')) || ''
  assert.doesNotMatch(outlineLine, /Office hours/, 'outline keeps schedule/objective lines only')
  const wide = buildRelevancePrompt(baseReq({ courseWide: true, purpose: 'open', want: 9 }))
  assert.match(wide.systemInstruction, /whole course.*different parts of the term/s)
  assert.match(wide.systemInstruction, /not been read yet/)
  assert.match(wide.systemInstruction, new RegExp(`at most ${SAVED.length}\\b`), 'want capped at the candidates shown')
}

function parseCases(): void {
  const shown = SAVED.map(packageCandidateView)
  const fenced = parseRelevanceChoice('```json\n{"picks":[3,"1",3,99,0,2],"reason":"externalities"}\n```', shown, 2)
  assert.deepEqual(fenced?.ids, ['s-w7', 's-syl'], 'valid, unique, in order, capped')
  assert.equal(fenced?.reason, 'externalities')
  assert.equal(parseRelevanceChoice('I think item 3', shown, 2), null)
  assert.equal(parseRelevanceChoice('{"picks":"3"}', shown, 2), null)
  assert.deepEqual(parseRelevanceChoice('{"picks":[]}', shown, 2)?.ids, [])
}

async function fallbackCases(): Promise<void> {
  const logs: string[] = []
  const log = (_l: 'info' | 'warn', m: string): void => {
    logs.push(m)
  }
  // No ranker / no budget → no call, rule order kept
  assert.equal(await askRelevanceRanker(undefined, baseReq(), { remaining: 2 }, log), null)
  let calls = 0
  const counting: RelevanceRanker = async () => {
    calls++
    return { ids: ['s-w7'], reason: 'r' }
  }
  const budget = { remaining: MAX_RANKING_CALLS_PER_RUN }
  assert.deepEqual((await askRelevanceRanker(counting, baseReq(), budget, log))?.ids, ['s-w7'])
  assert.deepEqual((await askRelevanceRanker(counting, baseReq(), budget, log))?.ids, ['s-w7'])
  assert.equal(await askRelevanceRanker(counting, baseReq(), budget, log), null, 'budget spent')
  assert.equal(calls, MAX_RANKING_CALLS_PER_RUN)

  // Failure (rate limit, network) → null + a plain log line; the task goes on
  const failing: RelevanceRanker = async () => {
    throw new Error('429 quota exhausted')
  }
  assert.equal(await askRelevanceRanker(failing, baseReq(), { remaining: 2 }, log), null)
  assert.match(logs.at(-1) || '', /Ranking unavailable \(429 quota exhausted\) — keeping the word-match order/)

  // Hung call → timeout, and the ranker's own signal is aborted so the request stops
  let innerSignal: AbortSignal | null = null
  const hanging: RelevanceRanker = (req) => {
    innerSignal = req.signal
    return new Promise(() => undefined)
  }
  const started = Date.now()
  assert.equal(await askRelevanceRanker(hanging, baseReq(), { remaining: 2 }, log, 60), null)
  assert.ok(Date.now() - started < 2000)
  assert.equal((innerSignal as AbortSignal | null)?.aborted, true)
  assert.match(logs.at(-1) || '', /no answer within/)

  // Picks that aren't candidates → treated as no answer
  const stranger: RelevanceRanker = async () => ({ ids: ['made-up'], reason: '' })
  assert.equal(await askRelevanceRanker(stranger, baseReq(), { remaining: 2 }, log), null)
  assert.match(logs.at(-1) || '', /picked nothing usable/)

  // Task cancelled → no call, no warning
  const ctl = new AbortController()
  ctl.abort()
  const before = logs.length
  assert.equal(await askRelevanceRanker(counting, baseReq({ signal: ctl.signal }), { remaining: 2 }, log), null)
  assert.equal(logs.length, before)
}

function mergeCases(): void {
  const byId = new Map([['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']])
  assert.deepEqual(mergeRanked(['A', 'B'], byId, null, 2, true), ['A', 'B'], 'no ranking → rule order')
  assert.deepEqual(mergeRanked(['A', 'B'], byId, ['d'], 3, true), ['D', 'A', 'B'], 'AI first, rules fill')
  assert.deepEqual(mergeRanked(['A', 'B'], byId, ['d'], 3, false), ['D'], 'package: AI choice only')
  assert.deepEqual(mergeRanked([], byId, ['c', 'x', 'c', 'a', 'b'], 2, false), ['C', 'A'])
}

function navCandidateCases(): void {
  const entries = [
    { text: 'Week 3: Elasticity' },
    { text: 'Week  3:   Elasticity' },
    { text: 'Mark as complete' },
    { text: 'Submit Assignment' },
    { text: 'Start Quiz 4' },
    { text: 'Course Syllabus' },
    { text: 'Week 7 To-Do List' },
    { text: 'Week 9: Monopoly' }
  ]
  const wide = navEntryCandidates(entries, true).map((c) => c.label)
  assert.deepEqual(wide, ['Week 3: Elasticity', 'Week 9: Monopoly'], 'unsafe, admin and duplicate entries never reach the model')
  const narrow = navEntryCandidates(entries, false).map((c) => c.label)
  assert.ok(narrow.includes('Course Syllabus'), 'a single assignment may need the syllabus')
  assert.ok(!narrow.some((l) => /mark as complete|submit|start quiz/i.test(l)))
  assert.equal(navEntryCandidates(entries, true)[0].id, 'week 3: elasticity', 'ids match the click-dedupe key')
}

async function meaningCase(): Promise<void> {
  // The prompt shares no topic word with the lecture that answers it ("pollution"/"river" vs
  // "Externalities"). A model that reads meaning picks it; the package keeps the AI's order.
  const byMeaning: RelevanceRanker = async (req) => {
    const ids = req.candidates.filter((c) => /externalit/i.test(c.label)).map((c) => c.id)
    return { ids, reason: 'market failure from pollution' }
  }
  const pool = packageCandidates(SAVED, false)
  const choice = await askRelevanceRanker(byMeaning, baseReq({ candidates: pool.map(packageCandidateView) }), { remaining: 1 })
  assert.ok(choice)
  const chosen = mergeRanked<CourseContextSnippet>([], new Map(pool.map((s) => [s.id, s])), choice.ids, 4, false)
  assert.deepEqual(chosen.map((s) => s.title), ['Week 7: Externalities'])
  assert.deepEqual(orderChosenPackage(chosen, SAVED, false).map((s) => s.id), ['s-w7'])
  assert.ok(!/pollut|river|mill/i.test(SAVED.find((s) => s.id === 's-w7')!.title), 'fixture really has no shared title word')
}

function courseWidePackageCase(): void {
  const pool = packageCandidates(SAVED, true)
  assert.deepEqual(
    pool.map((s) => s.id).sort(),
    ['s-w11', 's-w2', 's-w7'],
    'whole-course choice excludes the syllabus and to-do lists'
  )
  const picked = [SAVED[3], SAVED[2]] // AI order: Week 11, Week 7
  assert.deepEqual(
    orderChosenPackage(picked, SAVED, true).map((s) => s.id),
    ['s-w7', 's-w11', 's-syl'],
    'term order, syllabus appended as background'
  )
}

function spreadCases(): void {
  // Live run 11: 9 weeks saved (1–8, 12); the model ranked Weeks 3, 5, 7, 6, 4 — all early/middle
  const unit = (w: number): number => w
  const pool = [1, 2, 3, 4, 5, 6, 7, 8, 12]
  const out = spreadAcrossTerm([3, 5, 7, 6, 4], pool, unit, 5, (w) => (w === 12 ? 9 : 1))
  assert.deepEqual(out, [3, 5, 12, 7, 6], 'best of each third, then rank order')
  // A ranked late item is preferred over the weight fallback
  assert.deepEqual(spreadAcrossTerm([7, 12, 3], [1, 3, 7, 9, 12], unit, 3), [3, 7, 12])
  // Narrow terms / unnumbered / small asks keep the rank order
  assert.deepEqual(spreadAcrossTerm([2, 1], [1, 2], unit, 2), [2, 1])
  const byTitle = (t: string): number | null => (/(\d+)/.exec(t) ? Number(/(\d+)/.exec(t)![1]) : null)
  assert.deepEqual(spreadAcrossTerm(['b', 'a', 'c'], ['a', 'b', 'c'], byTitle, 3), ['b', 'a', 'c'])
  // Whole-course package candidates: one per week, the deck over its thin page
  const withDeck = [
    ...SAVED,
    snip('s-w7deck', 'Week 7 – Externalities slides', 'slides', 'Pigouvian taxes, Coase theorem, tradable permits. '.repeat(40), 7)
  ]
  const pool2 = packageCandidates(withDeck, true)
  assert.deepEqual(pool2.map((s) => s.id), ['s-w2', 's-w7deck', 's-w11'])
  // Live run 12: with real decks saved, a short lecture page (Week 5) must not take a deck's place
  const deck = (id: string, title: string): CourseContextSnippet => snip(id, title, 'slides', 'Deck text. '.repeat(300), 9)
  const run12 = [
    deck('d1', 'Week 1: Introduction'),
    snip('p5', 'Week 5: Lecture Video and Slides', 'slides', 'Watch the video and open the slides.'.repeat(18), 2),
    deck('d7', 'Week 7: Market intervention'),
    deck('d12', 'Week 12: The Balance of Payments'),
    deck('d13', 'Week 13: Environmental Impacts')
  ]
  assert.deepEqual(packageCandidates(run12, true).map((s) => s.id), ['d1', 'd7', 'd12', 'd13'])
}

/**
 * Live 2026-12-10 (ECON 320 final project deck): the ranking sent only the instructions, the deck cited
 * outside sources, the reference check removed them, and the required References slide disappeared.
 */
function deckPackageAndReferencesCases(): void {
  const instr = snip('i1', 'Final Project Instructions Google Doc', 'reading', 'Include a References slide listing all sources used in a standard citation format.', 9)
  const guide = snip('i2', 'Week 16: Lecture Video and Project Guidelines', 'transcript', 'Project guidelines and workshop details.', 8)
  const todo = snip('i3', 'Week 16 To-Do List', 'page', 'Finish the project. 0 of 4 items complete', 7)
  const fx = snip('c12', 'Week 12: The Balance of Payments and Exchange Rates', 'slides', 'Exchange rates, a strong dollar and tourism demand. '.repeat(60), 3)
  const mkt = snip('c7', 'Week 7: Market intervention', 'slides', 'Market structures, monopolistic competition, price controls. '.repeat(60), 2)
  const env = snip('c13', 'Week 13: Environmental Impacts', 'slides', 'Open-access resources and waste capacity. '.repeat(60), 1)
  const pool = [instr, guide, todo, fx, mkt, env]
  const isFrame = (s: CourseContextSnippet): boolean => isAdministrativeSource(s)
  assert.ok(isFrame(instr) && isFrame(todo) && !isFrame(fx), 'instructions/to-do frame the work; lectures are content')
  const prompt = 'tourism business exchange rates market structure'
  const weight = (s: CourseContextSnippet): number => prompt.split(' ').filter((w) => `${s.title} ${s.excerpt}`.toLowerCase().includes(w)).length
  // The model ranked only the instruction sources (what happened live)
  const pkg = composeAssignmentPackage([instr, guide, todo], pool, 4, isFrame, weight)
  assert.equal(pkg.filter(isFrame).length, 2, 'at most 2 framing sources')
  assert.ok(pkg.includes(fx) && pkg.includes(mkt), `course content added: ${pkg.map((s) => s.title).join(' | ')}`)
  // Thin lecture pages leave the single-assignment choice once 3+ real sources exist
  const shell1 = snip('s1', 'Week 1 Lecture Video and Slides: Introduction', 'slides', 'Watch the video. Open the slides.', 0)
  const candidates = packageCandidates([...pool, shell1], false).map((s) => s.id)
  assert.ok(!candidates.includes('s1') && candidates.includes('i1') && candidates.includes('i3'), candidates.join(','))
  assert.ok(packageCandidates([instr, shell1], false).some((s) => s.id === 's1'), 'kept when nothing better exists')
  // A model ranking that includes content keeps its order
  assert.deepEqual(composeAssignmentPackage([instr, env, fx, mkt], pool, 4, isFrame, weight).map((s) => s.id), ['i1', 'c13', 'c12', 'c7'])
  // No content saved at all → frame only
  assert.deepEqual(composeAssignmentPackage([instr, todo], [instr, todo], 4, isFrame, weight).map((s) => s.id), ['i1', 'i3'])

  assert.equal(referencesRequired('Include a References slide listing all sources used in a standard citation format.'), true)
  assert.equal(referencesRequired('Cite your sources in APA style.'), true)
  assert.equal(referencesRequired('Works Cited page required'), true)
  assert.equal(referencesRequired('Present for 5 minutes. Include a mission statement.'), false)

  const bp: DeliverableBlueprint = {
    title: 'Malama Aina Ecotours',
    subtitle: 'Tourism economics',
    kind: 'presentation',
    slides: [
      { title: 'Market structure', bullets: ['Monopolistic competition in outdoor recreation; market intervention through permits'] },
      { title: 'Exchange rate impacts', bullets: ['A strong dollar lowers foreign tourist demand; balance of payments effects'] }
    ] as unknown as DeliverableBlueprint['slides'],
    sections: [],
    citations: ['Hawaii Tourism Authority. (2020). Strategic Plan 2020-2025.'],
    humanStepsRemaining: []
  }
  const sources = pool.map((s) => ({ title: s.title, sourceKind: s.sourceKind }))
  const required = applyReferenceCheck(bp, {
    texts: ['Final project. Include a References slide listing all sources used in a standard citation format.'],
    sourceTitles: sources.map((s) => s.title),
    courseSources: sources,
    courseName: 'ECON 320'
  })
  assert.deepEqual(required.citations, [
    'Week 12: The Balance of Payments and Exchange Rates. Lecture slides, ECON 320.',
    'Week 7: Market intervention. Lecture slides, ECON 320.'
  ], 'cites only course material the deck draws on — not instructions, not the unused Week 13 deck')
  assert.match(required.humanStepsRemaining[0], /Hawaii Tourism Authority/, 'the outside source still goes to the student to look up')
  const notRequired = applyReferenceCheck(bp, { texts: ['Present your business idea.'], sourceTitles: [], courseSources: sources, courseName: 'ECON 320' })
  assert.deepEqual(notRequired.citations, [], 'no reference list invented when none is asked for')
  assert.deepEqual(courseMaterialCitations({ ...bp, slides: [] as unknown as DeliverableBlueprint['slides'] }, sources, 'ECON 320'), [], 'nothing cited that the work does not use')
}

function outlineCase(): void {
  assert.equal(courseOutlineFrom(SAVED.filter((s) => s.sourceKind !== 'syllabus')), '')
  const outline = courseOutlineFrom(SAVED)
  assert.match(outline, /Week 2 Supply and demand; Week 7 Market failure/)
  assert.match(outline, /Learning objectives/)
  assert.ok(outline.length <= 800)
}

export const suite: TestSuite = {
  name: 'relevance by meaning (ranker)',
  run: async () => {
    promptCase()
    parseCases()
    await fallbackCases()
    mergeCases()
    navCandidateCases()
    await meaningCase()
    courseWidePackageCase()
    spreadCases()
    deckPackageAndReferencesCases()
    outlineCase()
    console.log('  ✓ relevance: prompt + outline, parser, fallbacks (no key/429/timeout/budget/unusable/cancel), merge, safe TOC candidates, no-shared-words pick, whole-course package order')
  }
}
