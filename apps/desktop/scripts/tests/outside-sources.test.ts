/**
 * Outside sources for thinly covered concepts (NOT-38 part outside-sources). The owner's asks, from the
 * task: 1 to 3 free open links per thin concept, each with a one-line reason, always labelled Outside
 * source, never an anchor for checked practice, never paywalled, cached, rules rather than a model.
 * Titles and responses are shaped like the saved real courses and the open sites' real answers; no test
 * here reaches the network.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import * as React from 'react'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { CourseKnowledgeIndex, KnowledgeEntry } from '../../electron/services/autofill/portal/course-model/concept-types'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { NO_PACE, OutsideSourceService, EMPTY_TTL_MS, PARTIAL_TTL_MS, FOUND_TTL_MS, PASS_GAP_MS } from '../../electron/services/autofill/portal/study/outside/outside-service'
import { OUTSIDE_LABEL, fitOf, openStaxCandidates, isFreeToRead, selectSources, type OutsideCandidate } from '../../electron/services/autofill/portal/study/outside/outside-select'
import { THIN_ENTRIES, termOfTitle, thinTerms } from '../../electron/services/autofill/portal/study/outside/outside-terms'
import { StudyService } from '../../electron/services/autofill/portal/study/study-service'
import { OutsideCard } from '../../src/autofill/tabs/study/StudyUnits'
import type { TestSuite } from './suites'

const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000

const entry = (id: string, kind: KnowledgeEntry['kind'], title: string, summary: string, unitTitle = 'Mod 3: Assigned Readings'): KnowledgeEntry => ({ id, kind, title, summary, unitId: `u:${unitTitle}`, unitTitle, keywords: [], citations: [{ sourceId: 's1', sourceTitle: 'Reading' }], updatedAt: 0 })
const indexOf = (entries: KnowledgeEntry[]): CourseKnowledgeIndex => ({ version: 2, courseKey: 'c', courseName: 'ECON/WGSS-361', subjectSignals: [], sources: {}, entries, studentNotes: [], updatedAt: 0 })

const long = 'x'.repeat(300)

function termCases(): void {
  // Titles as the saved real courses hold them
  assert.equal(termOfTitle('Gender and Development - Beneria (36 pp): WID emerged from liberal feminist…'), 'Gender and Development')
  assert.equal(termOfTitle('Week 6: Lecture Video and Slides', 'Week 6: Market Structure and Pricing'), 'Market Structure and Pricing')
  assert.equal(termOfTitle('Equilibrium Price'), 'Equilibrium Price')
  for (const junk of ['This', 'As Tinker (1990', 'CORK Piovey Fhest TE Lo 3 :', 'Introduction', 'Qd = 120 - 4P']) assert.equal(termOfTitle(junk), '', `"${junk}" names no concept`)

  const e = (i: number, title: string, text = 'short'): KnowledgeEntry => entry(`e${i}`, 'definition', title, text)
  const thin = thinTerms(
    indexOf([
      e(1, 'Equilibrium Price'), // one short entry: thin
      e(2, 'Opportunity Cost', long), e(3, 'Opportunity Cost', long), e(4, 'Opportunity Cost', long), // THIN_ENTRIES long entries: covered
      e(5, 'Marginal Revenue', long), // one long entry: still thin (fewer than THIN_ENTRIES)
      e(6, 'This')
    ])
  )
  assert.equal(THIN_ENTRIES, 3)
  assert.deepEqual(thin.map((t) => t.term), ['Equilibrium Price', 'Marginal Revenue'], 'thin terms, the thinnest first; junk and covered terms left out')
}

const cand = (provider: OutsideCandidate['provider'], title: string, url: string, text: string, extra: Partial<OutsideCandidate> = {}): OutsideCandidate => ({ provider, title, url, text, ...extra })

function freeCases(): void {
  const paper = (url: string, oaStatus: string, isOa = true): OutsideCandidate => cand('openalex', 'Market structure and pricing', url, 'x', { oaStatus, isOa })
  assert.equal(isFreeToRead(paper('https://www.econstor.eu/bitstream/10419/220616/1/p.pdf', 'green')), true)
  assert.equal(isFreeToRead(paper('https://doi.org/10.1000/xyz', 'gold')), false, 'a DOI lands on the publisher')
  assert.equal(isFreeToRead(paper('https://www.econstor.eu/p.pdf', 'closed', false)), false)
  assert.equal(isFreeToRead(paper('https://www.econstor.eu/p.pdf', 'bronze')), false, 'free to read only until the publisher says otherwise')
  assert.equal(isFreeToRead(paper('http://www.econstor.eu/p.pdf', 'green')), false, 'https only')
  assert.equal(isFreeToRead(paper('https://www.jstor.org/stable/123', 'green')), false, 'a seller of access, not an open gold copy')
  assert.equal(isFreeToRead(paper('https://link.springer.com/content/pdf/10.1007/x.pdf', 'hybrid')), false)
  assert.equal(isFreeToRead(paper('https://link.springer.com/content/pdf/10.1007/x.pdf', 'gold')), true, 'a gold paper on a publisher site is open')
  assert.equal(isFreeToRead(paper('https://example.edu/login?next=/paper.pdf', 'green')), false, 'a sign-in page in the way')
  assert.equal(isFreeToRead(cand('wikipedia', 'Tax incidence', 'https://en.wikipedia.org/wiki/Tax_incidence', 'x')), true)
  assert.equal(isFreeToRead(cand('wikipedia', 'Tax incidence', 'https://evil.example/wiki/Tax_incidence', 'x')), false, 'a provider is trusted only on its own site')
  assert.equal(isFreeToRead(cand('ocw', 'Course', 'https://ocw.mit.edu/courses/15-010-economic-analysis-for-business-decisions-fall-2004/', 'x')), true)
  assert.equal(isFreeToRead(cand('openstax', 'Book', 'https://openstax.org/details/books/principles-microeconomics-3e', 'x')), true)
}

const WIKI_TAX = 'Tax incidence is the analysis of the effect of a particular tax on the distribution of economic welfare. Tax incidence is said to "fall" upon the group that ultimately bears the burden of the tax.'

function selectCases(): void {
  const term = 'Tax incidence'
  const good = cand('wikipedia', 'Tax incidence', 'https://en.wikipedia.org/wiki/Tax_incidence', WIKI_TAX)
  const offTopic = cand('wikipedia', 'Value-added tax', 'https://en.wikipedia.org/wiki/Value-added_tax', 'A value-added tax is a consumption tax levied on the value added at each stage of production.')
  assert.ok(fitOf(term, good) >= 0.9)
  assert.equal(fitOf(term, offTopic), 0, 'a page that only shares a word is not about the concept')

  const openPaper = cand('openalex', 'Tax incidence theory', 'https://www.econstor.eu/p.pdf', `${WIKI_TAX} We study tax incidence in competitive markets.`, { isOa: true, oaStatus: 'green', year: '2012', cited: 40 })
  const closedPaper = cand('openalex', 'Tax incidence and welfare', 'https://www.jstor.org/stable/1', `${WIKI_TAX} Tax incidence welfare.`, { isOa: true, oaStatus: 'green', cited: 40 })
  const course = cand('ocw', 'Tax Incidence and Public Finance', 'https://ocw.mit.edu/courses/14-41-public-finance-and-public-policy-fall-2010/', 'Covers tax incidence, efficiency and the design of taxes.')
  const picked = selectSources(term, [offTopic, closedPaper, good, good, openPaper, course])
  assert.deepEqual(picked.map((p) => p.from).sort(), ['MIT OpenCourseWare', 'Open-access paper', 'Wikipedia'], 'one of each kind')
  assert.equal(picked.length, 3)
  assert.equal(selectSources(term, [openPaper, { ...openPaper, cited: 2 }]).length, 1, 'only one paper, and a paper few have cited is not offered')
  assert.equal(selectSources(term, [{ ...openPaper, cited: 2 }]).length, 0)
  assert.ok(picked.every((p) => p.concept === term && p.about.length > 10 && p.about.length < 200 && !p.about.includes('\n')), 'each has a one-line reason, for its concept')
  assert.ok(!picked.some((p) => p.url.includes('jstor') || p.url.includes('Value-added')), 'the paywalled paper and the off-topic page are out')
  assert.equal(selectSources(term, [offTopic, closedPaper]).length, 0, 'nothing free and fitting: nothing shown, never a filler')
  assert.equal(selectSources('Elasticity of demand', [...openStaxCandidates('Elasticity of demand')]).length, 1)
  assert.equal(selectSources('Market Structure and Pricing', [...Array(6)].map((_, i) => cand('wikipedia', `Market structure and pricing ${i}`, `https://en.wikipedia.org/wiki/M${i}`, 'Market structure and pricing text '.repeat(8)))).length, 1, 'at most one per kind, so at most three in all')
}

/** The open sites' answers, shaped as they really come back. */
function fakeWeb(log: string[], down = false): (url: string) => Promise<unknown | null> {
  return async (url) => {
    log.push(url)
    if (down) return null
    if (url.includes('en.wikipedia.org/w/api.php')) {
      const hit = (index: number, title: string, extract: string, extra: object = {}): object => ({ title, index, extract, fullurl: `https://en.wikipedia.org/wiki/${title.replace(/ /g, '_')}`, ...extra })
      return {
        batchcomplete: '',
        query: {
          pages: {
            '1': hit(1, 'Demand schedule', 'In economics, a demand schedule is a table that shows the quantity demanded of a good at different price levels. A demand schedule can be graphed as a continuous demand curve.'),
            '2': hit(2, 'Equilibrium price', 'In economics, economic equilibrium is a situation in which economic forces such as supply and demand are balanced. The equilibrium price is the price at which the quantity supplied equals the quantity demanded.'),
            '3': hit(3, 'Demand (disambiguation)', 'Demand may refer to the quantity of a good or service that buyers want at a price, or to a demand for payment.', { pageprops: { disambiguation: '' } })
          }
        }
      }
    }
    if (url.includes('api.openalex.org')) return { results: [] }
    if (url.includes('api.learn.mit.edu')) return { results: [{ title: 'Economic Analysis for Business Decisions', url: 'https://ocw.mit.edu/courses/15-010-economic-analysis-for-business-decisions-fall-2004/', free: true, description: 'Microeconomics: demand schedule, equilibrium price and market structure for business decisions.' }] }
    return null
  }
}

async function serviceCases(dir: string): Promise<void> {
  const index = indexOf([entry('d1', 'definition', 'Demand Schedule', 'a table that lists the quantity buyers choose at each price of a good', 'Unit 1'), entry('d2', 'definition', 'Equilibrium Price', 'the price at which the quantity supplied equals the quantity demanded', 'Unit 1'), entry('d3', 'formula', 'Qd = 120 - 4P', 'x', 'Unit 1')])
  const log: string[] = []
  const dead = new Set<string>()
  let now = NOW
  const svc = new OutsideSourceService({ baseDir: join(dir, 'a'), now: () => now, pace: NO_PACE, fetchJson: fakeWeb(log), checkLink: async (u) => !dead.has(u) })
  assert.deepEqual(svc.view('ECON 210', index), [], 'nothing is shown before a look-up')
  await svc.refresh('ECON 210', index)
  const seen = svc.view('ECON 210', index)
  const forTerm = (t: string): typeof seen => seen.filter((s) => s.concept === t)
  for (const t of ['Demand Schedule', 'Equilibrium Price']) {
    const n = forTerm(t).length
    assert.ok(n >= 1 && n <= 3, `${t}: ${n} sources`)
  }
  assert.ok(forTerm('Demand Schedule').some((s) => s.from === 'Wikipedia' && s.url === 'https://en.wikipedia.org/wiki/Demand_schedule'))
  assert.ok(forTerm('Equilibrium Price').some((s) => s.url === 'https://en.wikipedia.org/wiki/Equilibrium_price'))
  assert.ok(!forTerm('Equilibrium Price').some((s) => s.url.includes('Demand_schedule')), 'the search also returned another concept’s page: it is not offered here')
  assert.ok(!seen.some((s) => s.url.includes('disambiguation')), 'a disambiguation page is no source')

  // Kept: asking again within the time makes no request
  const calls = log.length
  now += PASS_GAP_MS + 1
  await svc.refresh('ECON 210', index)
  assert.equal(log.length, calls, 'fresh sources are not looked up again')
  assert.deepEqual(svc.view('ECON 210', index), seen)
  // A new service on the same folder finds them kept
  assert.deepEqual(new OutsideSourceService({ baseDir: join(dir, 'a'), now: () => now }).view('ECON 210', index), seen, 'kept across launches')
  // After the time, they are looked up again
  now += FOUND_TTL_MS + 1
  await svc.refresh('ECON 210', index)
  assert.ok(log.length > calls, 'old sources are looked up again')

  // A dead link never takes a place, and a link that stops working is replaced on the next look-up
  const log2: string[] = []
  const svc2 = new OutsideSourceService({ baseDir: join(dir, 'b'), now: () => now, pace: NO_PACE, fetchJson: fakeWeb(log2), checkLink: async (u) => !u.includes('Demand_schedule') })
  await svc2.refresh('ECON 210', index)
  assert.ok(!svc2.view('ECON 210', index).some((s) => s.url.includes('Demand_schedule')), 'a link that does not open is not shown')
  assert.ok(svc2.view('ECON 210', index).some((s) => s.concept === 'Demand Schedule'), 'the working ones still are')

  // No network: nothing shown, nothing kept as "found nothing", tried again at the next pass
  const log3: string[] = []
  let up = false
  const svc3 = new OutsideSourceService({ baseDir: join(dir, 'c'), now: () => now, pace: NO_PACE, fetchJson: async (u, t) => (up ? fakeWeb(log3)(u) : (log3.push(u), null)), checkLink: async () => true })
  await svc3.refresh('ECON 210', index)
  assert.deepEqual(svc3.view('ECON 210', index), [])
  assert.ok(svc3.pending('ECON 210', index), 'an unreachable network is not remembered as an empty answer')
  await svc3.refresh('ECON 210', index)
  const unreachableCalls = log3.length
  now += PASS_GAP_MS + 1
  up = true
  await svc3.refresh('ECON 210', index)
  assert.ok(log3.length > unreachableCalls && svc3.view('ECON 210', index).length > 0, 'the next pass finds them once the network is back')

  // OpenAlex has a small keyless daily allowance: not asked when three other sources already fit
  const log5: string[] = []
  const svc5 = new OutsideSourceService({ baseDir: join(dir, 'e'), now: () => now, pace: NO_PACE, fetchJson: fakeWeb(log5), checkLink: async () => true })
  await svc5.refresh('ECON 210', indexOf([entry('d1', 'definition', 'Demand Schedule', 'a table that lists the quantity buyers choose at each price of a good', 'Unit 1')]))
  assert.ok(!log5.some((u) => u.includes('api.openalex.org')), 'OpenAlex is left alone when two or more sources already fit')
  // ...asked when little fits, and left alone for hours once it refuses
  const log6: string[] = []
  const twoOdd = indexOf([entry('o1', 'definition', 'Cultural Hegemony', 'domination of a society by the ideas of its ruling class', 'Unit 2'), entry('o2', 'definition', 'Subaltern Studies', 'a group of historians of south asia writing history from below', 'Unit 2')])
  const refused: (u: string) => Promise<unknown | null> = async (u) => (log6.push(u), u.includes('api.openalex.org') ? null : { results: [], query: { search: [] }, batchcomplete: '' })
  const svc6 = new OutsideSourceService({ baseDir: join(dir, 'f'), now: () => now, pace: { ...NO_PACE, openAlexBackoffMs: 3_600_000 }, fetchJson: refused, checkLink: async () => true })
  await svc6.refresh('ECON 210', twoOdd)
  assert.equal(log6.filter((u) => u.includes('api.openalex.org')).length, 1, 'one refusal, and the second concept does not ask again')

  // One site failing while another answers: what was found is kept, but only for a few hours
  const wikiDown: (u: string) => Promise<unknown | null> = async (u) => (u.includes('wikipedia.org') ? null : fakeWeb([])(u))
  const svc7 = new OutsideSourceService({ baseDir: join(dir, 'g'), now: () => now, pace: NO_PACE, fetchJson: wikiDown, checkLink: async () => true })
  await svc7.refresh('ECON 210', index)
  assert.ok(svc7.view('ECON 210', index).length > 0 && !svc7.view('ECON 210', index).some((s) => s.from === 'Wikipedia'), 'OpenStax and MIT still show while Wikipedia is down')
  assert.equal(svc7.pending('ECON 210', index), false)
  now += PARTIAL_TTL_MS + 1
  assert.equal(svc7.pending('ECON 210', index), true, 'a partial look-up is repeated well before a whole one would be')

  // Found nothing at all (sites reached, no fit): kept shorter
  const odd = indexOf([entry('o1', 'definition', 'Cultural Hegemony', 'domination of a society by the ideas of its ruling class', 'Unit 2')])
  const svc4 = new OutsideSourceService({ baseDir: join(dir, 'd'), now: () => now, pace: NO_PACE, fetchJson: async () => ({ results: [], query: { search: [] } }), checkLink: async () => true })
  await svc4.refresh('ECON 210', odd)
  assert.equal(svc4.pending('ECON 210', odd), false)
  assert.deepEqual(svc4.view('ECON 210', odd), [])
  now += EMPTY_TTL_MS + 1
  assert.equal(svc4.pending('ECON 210', odd), true, 'an empty answer is asked again sooner than a found one')
}

const COURSE = 'ECON 210'
const UNIT_TEXT = ['--- Page 1 ---', 'Demand Schedule: a table that lists the quantity buyers choose at each price of a good.', 'Equilibrium Price: the price at which the quantity supplied equals the quantity demanded.'].join('\n')

async function neverAnAnchor(dir: string): Promise<void> {
  const model = new CourseModel(join(dir, 'm'))
  const tree: CourseTree = {
    version: 1,
    sourceId: 'canvas',
    courseName: COURSE,
    courseUrl: 'https://lms.test/courses/210',
    readAt: NOW,
    nodes: [
      { id: 'm1', parentId: null, kind: 'module', title: 'Unit 1: Supply and Demand', order: 1, readable: false },
      { id: 'file:m1', parentId: 'm1', kind: 'file', title: 'Unit 1 slides', order: 0, readable: true }
    ]
  }
  model.tree.saveTree(tree)
  model.tree.saveItem(COURSE, { nodeId: 'file:m1', doc: { text: UNIT_TEXT, quality: 'text', kind: 'pdf', byteLength: UNIT_TEXT.length } })
  await model.refresh(COURSE)
  const before = JSON.stringify(model.concepts.load(COURSE)!.entries)
  const outside = new OutsideSourceService({ baseDir: join(dir, 'm'), now: () => NOW, pace: NO_PACE, fetchJson: fakeWeb([]), checkLink: async () => true })
  const study = new StudyService({ baseDir: join(dir, 'm'), model, checklist: () => [], sheetsDir: (c) => join(dir, 'sheets', c), now: () => NOW, renderPdf: async () => null, outside })
  const first = await study.practice(COURSE)
  assert.equal(first.outsideLooking, true, 'the page is told a look-up is under way')
  await outside.refresh(COURSE, model.concepts.load(COURSE)!)
  const view = await study.practice(COURSE)
  assert.ok(view.outside.length >= 1, 'the view carries what was found')
  assert.equal(view.outsideLooking, undefined)
  const quiz = await study.practiceQuiz({ course: COURSE })
  assert.ok(quiz.questions.length > 0)
  const sourceTitles = new Set(['Unit 1 slides'])
  for (const q of quiz.questions) {
    const answered = await study.practiceAnswer({ course: COURSE, itemId: q.id, response: 'x', selfRating: 'good' })
    assert.ok(sourceTitles.has(answered.cite.sourceTitle), `question quotes the course's own "${answered.cite.sourceTitle}"`)
    assert.ok(!view.outside.some((s) => answered.cite.quote.includes(s.title) || s.url === answered.cite.sourceTitle))
  }
  assert.equal(JSON.stringify(model.concepts.load(COURSE)!.entries), before, 'outside sources are not added to the course material')
}

function labelCases(): void {
  // The test bundle compiles JSX the classic way, which needs React in scope
  ;(globalThis as { React?: typeof React }).React = React
  const html = renderToStaticMarkup(
    React.createElement(OutsideCard, {
      sources: [
        { concept: 'Tax incidence', from: 'Wikipedia', title: 'Tax incidence', url: 'https://en.wikipedia.org/wiki/Tax_incidence', about: 'Plain overview.' },
        { concept: 'Tax incidence', from: 'OpenStax', title: 'Principles of Microeconomics 3e', url: 'https://openstax.org/details/books/principles-microeconomics-3e', about: 'Free open textbook.' }
      ]
    })
  )
  assert.equal(html.split(`>${OUTSIDE_LABEL}<`).length - 1, 2, 'every link carries the Outside source label')
  assert.equal(html.split('<a ').length - 1, 2)
  assert.ok(OUTSIDE_LABEL === 'Outside source')
}

export const suite: TestSuite = {
  name: 'outside sources (thin concepts, free-only selection, labelled, cached, never an anchor)',
  async run() {
    termCases()
    freeCases()
    selectCases()
    labelCases()
    const dir = mkdtempSync(join(tmpdir(), 'af-outside-'))
    try {
      await serviceCases(dir)
      await neverAnAnchor(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
