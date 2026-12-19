/**
 * Spec coverage (roadmap M2): find the assignment's instructions, extract the requirement list once
 * (cached), steer the writer with it, and report which requirements the finished deliverable covers.
 * Synthetic data only; every model call goes to a local fake Gemini server (zero network/API use).
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import {
  generateDeliverableFromPage,
  type DeliverableBlueprint,
  type DeliverableDetectionResult
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  applySpecCoverage,
  buildRequirementsChecklistBlock,
  checkCoverageDeterministic,
  checkSpecCoverage,
  parseCountRequirement,
  prepareSpecPlan,
  readCoverageReport,
  readCoverageSummary,
  selectSpecSources,
  type SpecRequirement,
  type SpecSourceCandidate
} from '../../electron/services/autofill/portal/deliver/spec-coverage'
import type { TestSuite } from './suites'

const ASSIGNMENT = 'Policy Brief 2: Carbon Tax Presentation'

const REQUIREMENTS = [
  { id: 'a', text: 'Explain how the carbon tax works and its incidence on low-income households', kind: 'content' },
  { id: 'b', text: 'Compare the carbon tax with a cap-and-trade alternative', kind: 'content' },
  { id: 'c', text: "Present evidence from British Columbia's carbon tax since 2008", kind: 'content' },
  { id: 'd', text: 'Recommend a revenue recycling design such as dividends or rebates', kind: 'content' },
  { id: 'e', text: 'Use 8-10 slides', kind: 'format' },
  { id: 'f', text: 'Cite at least three sources', kind: 'format' },
  { id: 'g', text: 'Submit the slides in the LMS dropbox by Friday', kind: 'logistics' }
]

const CITATIONS = [
  'Metcalf, G. (2019). Paying for Pollution: Why a Carbon Tax Is Good for America. Oxford University Press.',
  'Nordhaus, W. (2013). The Climate Casino. Yale University Press.',
  'Stern, N. (2007). The Economics of Climate Change. Cambridge University Press.'
]

const notes = (topic: string): string =>
  `In this part I walk through ${topic}. The point is to show the mechanism clearly and connect it back to the readings, so the audience sees why the price signal matters for fuel choices and household budgets over time.`

/** A deck that covers R1, R3, slide count and sources — but never cap-and-trade or revenue recycling. */
const INCOMPLETE_DECK = {
  title: 'Pricing Carbon: The Case of British Columbia',
  subtitle: 'Policy Brief 2',
  slides: [
    { heading: 'How a carbon tax works', bullets: ['A per-tonne price on fossil fuel emissions', 'Incidence on low-income households: energy is a larger share of their budgets'], speakerNotes: notes('the basic price mechanism'), layout: 'bullets' },
    { heading: 'Evidence from British Columbia since 2008', bullets: ['Fuel use per person fell relative to the rest of Canada', 'Economic growth kept pace with other provinces'], speakerNotes: notes('the provincial record'), layout: 'bullets' },
    { heading: 'Emissions and the price path', bullets: ['The rate rose on a published schedule', 'Predictability helped firms plan'], speakerNotes: notes('the schedule'), layout: 'bullets' },
    { heading: 'Who pays at the pump', bullets: ['Rural drivers face longer commutes', 'Heating costs vary by region'], speakerNotes: notes('regional differences'), layout: 'bullets' },
    { heading: 'Business response', bullets: ['Energy-intensive firms invested in efficiency', 'Some output shifted between sectors'], speakerNotes: notes('firm behaviour'), layout: 'bullets' },
    { heading: 'Public opinion over time', bullets: ['Support dipped early, then recovered', 'Visibility of the price shaped attitudes'], speakerNotes: notes('polling'), layout: 'bullets' },
    { heading: 'Takeaways', bullets: ['Prices change behaviour at the margin', 'Distribution matters for durability'], speakerNotes: notes('the conclusions'), layout: 'bullets' }
  ],
  sections: [],
  citations: CITATIONS,
  humanStepsRemaining: ['Review the slides before you present.']
}

const PAGE_TEXT =
  `${ASSIGNMENT}\nDue Friday. Read the Policy Brief 2 Instructions document linked below and build a short slide presentation ` +
  'for the class on carbon pricing. Upload your file to the dropbox when you are done. '.repeat(3)

const SPEC_DOC =
  'Policy Brief 2 — Instructions. Your presentation must explain how the carbon tax works and who bears it, ' +
  'compare it with a cap-and-trade alternative, present evidence from British Columbia since 2008, and recommend ' +
  'a revenue recycling design. Use 8-10 slides and cite at least three sources. Submit in the dropbox by Friday. ' +
  'Grading criteria: accuracy (40 points), use of evidence (30 points), clarity (30 points).'

const SNIPPETS: SpecSourceCandidate[] = [
  { title: 'ECON 101 Syllabus Fall 2026', sourceKind: 'syllabus', excerpt: 'Course policies. All assignments must be submitted on time. Grading criteria: points are required... '.repeat(6) },
  { title: 'Chapter 4: Trade Theory', sourceKind: 'reading', excerpt: 'Comparative advantage explains why countries trade. Students should read pages 40-60 and include notes. '.repeat(5) },
  { title: 'Week 3 Reading Guidelines', sourceKind: 'reading', excerpt: 'Guidelines for reading academic articles: you should skim the abstract first and must take notes. '.repeat(4) },
  { title: 'Policy Brief 1 Instructions', sourceKind: 'reading', excerpt: 'Policy Brief 1: you must write about minimum wage policy and include at least two sources. '.repeat(4) },
  { title: 'Policy Brief 2 Instructions (Google Doc)', sourceKind: 'reading', excerpt: SPEC_DOC }
]

function collectTexts(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => collectTexts(n, out))
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'text' && typeof v === 'string') out.push(v)
      else collectTexts(v, out)
    }
  }
  return out
}

interface FakeGemini {
  port: number
  calls: { extract: number; judge: number; deliverable: number }
  prompts: { judge: string; deliverable: string }
  deck: { current: unknown }
  failExtraction: { current: boolean }
  close: () => void
}

async function startFakeGemini(): Promise<FakeGemini> {
  const calls = { extract: 0, judge: 0, deliverable: 0 }
  const prompts = { judge: '', deliverable: '' }
  const deck = { current: INCOMPLETE_DECK as unknown }
  const failExtraction = { current: false }
  const reply = (res: http.ServerResponse, obj: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }] }))
  }
  const srv = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const text = collectTexts(JSON.parse(raw || '{}')).join('\n')
      if (text.includes('separately gradable requirements')) {
        calls.extract++
        if (failExtraction.current) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Bad request (test)' } }))
          return
        }
        reply(res, { requirements: REQUIREMENTS })
      } else if (text.includes('strict teaching assistant')) {
        calls.judge++
        prompts.judge = text
        const ids = [...text.matchAll(/^(R\d+)\. /gm)].map((m) => m[1])
        reply(res, { results: ids.map((id) => ({ id, status: 'missing', where: '' })) })
      } else {
        calls.deliverable++
        prompts.deliverable = text
        reply(res, deck.current)
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  return {
    port: (srv.address() as { port: number }).port,
    calls,
    prompts,
    deck,
    failExtraction,
    close: () => srv.close()
  }
}

export const suite: TestSuite = {
  name: 'Spec coverage (find spec → cached requirement list → steer → coverage check)',
  run: async () => {
    // 1. Spec detection: the assignment's own instructions, never the syllabus, an unrelated
    //    reading, generic reading guidelines, or the sibling assignment's instructions.
    const sel = selectSpecSources({ assignmentTitle: ASSIGNMENT, pageText: PAGE_TEXT, snippets: SNIPPETS })
    assert.ok(sel, 'a spec is found')
    assert.deepEqual(
      sel.sources.map((s) => s.title),
      ['Policy Brief 2 Instructions (Google Doc)', 'Assignment page'],
      'instructions doc first, then the assignment page'
    )
    assert.ok(!sel.specText.includes('minimum wage'), 'the sibling assignment (Brief 1) is not this spec')
    assert.equal(selectSpecSources({ assignmentTitle: 'Quiz 3', pageText: 'Start quiz', snippets: SNIPPETS.slice(0, 3) }), null, 'no spec → null')
    // A grounded rubric counts even without a title overlap
    const rubricSel = selectSpecSources({
      assignmentTitle: 'Final Reflection',
      pageText: '',
      snippets: [{ title: 'Grading Rubric', sourceKind: 'rubric', excerpt: 'Criteria: thesis (10 points), evidence (10 points), must cite readings. '.repeat(3) }],
      groundedTitles: ['Grading Rubric']
    })
    assert.equal(rubricSel?.sources[0]?.title, 'Grading Rubric')
    // A to-do list page that names the instructions doc picks it, even with no title overlap
    const todoSel = selectSpecSources({
      assignmentTitle: 'Week 9 To-Do List',
      pageText: 'Week 9 tasks: watch the lecture; read the Policy Brief 2 Instructions (Google Doc); start your slides.',
      snippets: SNIPPETS
    })
    assert.equal(todoSel?.sources[0]?.title, 'Policy Brief 2 Instructions (Google Doc)')

    // Count parsing (universal format checks)
    assert.deepEqual(parseCountRequirement('Use 8-10 slides', 'slides?'), { min: 8, max: 10 })
    assert.deepEqual(parseCountRequirement('between ten and twelve content slides', 'slides?'), { min: 10, max: 12 })
    assert.equal(parseCountRequirement('Cite at least three sources', 'sources?')?.min, 3)

    const fake = await startFakeGemini()
    const cacheDir = mkdtempSync(join(tmpdir(), 'spec-cov-cache-'))
    const baseDir = mkdtempSync(join(tmpdir(), 'spec-cov-out-'))
    const logs: string[] = []
    const deps = {
      apiKey: 'AIzaFAKE-spec-coverage-key',
      signal: AbortSignal.timeout(20_000),
      onLog: (_lvl: 'info' | 'warn', msg: string) => logs.push(msg),
      endpointOverride: { gemini: `http://127.0.0.1:${fake.port}` }
    }
    try {
      // 2. Extraction: exactly one model call, then a cache hit makes zero calls
      const plan = await prepareSpecPlan({ ...deps, assignmentTitle: ASSIGNMENT, pageText: PAGE_TEXT, snippets: SNIPPETS, cacheDir })
      assert.ok(plan, 'plan built')
      assert.equal(fake.calls.extract, 1, 'one extraction call')
      assert.equal(plan.fromCache, false)
      assert.deepEqual(plan.requirements.map((r) => r.id), ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'], 'ids normalized')
      const again = await prepareSpecPlan({ ...deps, assignmentTitle: ASSIGNMENT, pageText: PAGE_TEXT, snippets: SNIPPETS, cacheDir })
      assert.equal(fake.calls.extract, 1, 'cache hit makes zero model calls')
      assert.equal(again?.fromCache, true)
      assert.ok(existsSync(join(cacheDir, 'spec-requirements-cache.json')))

      // 3. Steering: the deliverable prompt carries the checklist; logistics are student steps
      assert.ok(plan.checklistBlock.includes('R2. [content] Compare the carbon tax with a cap-and-trade alternative'))
      assert.ok(!/R7\. \[/.test(plan.checklistBlock), 'logistics are not a content item')
      assert.ok(/Student-only steps[\s\S]*Submit the slides in the LMS dropbox/.test(plan.checklistBlock))
      const detection: DeliverableDetectionResult = {
        isDeliverablePage: true,
        kind: 'presentation',
        hasFileUpload: true,
        hasOnlyCommentInputs: true,
        requiresRecording: false,
        isProctoredExam: false,
        requiresProctoring: false,
        reason: 'test'
      }
      const snapshot = {
        target: { windowId: 1, tabId: 1 },
        url: 'https://lms.example.edu/assignments/2',
        title: ASSIGNMENT,
        documentText: PAGE_TEXT,
        fields: [],
        figures: [],
        totalControlsOnPage: 0,
        alreadyAnsweredCount: 0
      } as unknown as DomPageSnapshot
      const built = await generateDeliverableFromPage({
        ...deps,
        course: 'ECON 101',
        assignmentTitle: ASSIGNMENT,
        detection,
        snapshot,
        // The three cited works are sent as sources of their own (a reference is kept only when it
        // matches a sent source, not a reading-list line inside the instructions)
        courseContextBlock: [
          '<course_materials>',
          `[Source 1 | instructions] Policy Brief 2 Instructions (Google Doc)\n${SPEC_DOC}`,
          ...CITATIONS.map((c, i) => `\n[Source ${i + 2} | reading] Reading ${i + 1}\n${c}\nChapter 1. Carbon prices and the people who pay them.`),
          '</course_materials>'
        ].join('\n'),
        courseSources: [{ title: 'Policy Brief 2 Instructions (Google Doc)', sourceKind: 'reading' }],
        requirementsChecklist: plan.checklistBlock,
        baseDir
      })
      assert.equal(fake.calls.deliverable, 1)
      assert.ok(fake.prompts.deliverable.includes('<assignment_requirements'), 'prompt contains the checklist')
      assert.ok(fake.prompts.deliverable.includes('R4. [content] Recommend a revenue recycling design'))

      // 4. Coverage, deterministic pass: the 2 omitted requirements are missing, logistics not counted
      const stored = JSON.parse(readFileSync(join(built.folderPath, '.blueprint.json'), 'utf8')).blueprint as DeliverableBlueprint
      const rules = checkCoverageDeterministic(plan.requirements, stored)
      const byId = Object.fromEntries(rules.map((d) => [d.req.id, d.status]))
      assert.deepEqual(byId, { R1: 'covered', R2: 'missing', R3: 'covered', R4: 'missing', R5: 'covered', R6: 'covered' })
      const offline = await checkSpecCoverage({ ...deps, apiKey: '', requirements: plan.requirements, blueprint: stored })
      assert.equal(offline.judgeUsed, false)
      assert.deepEqual(offline.summary, {
        covered: 4,
        total: 6,
        missing: [REQUIREMENTS[1].text, REQUIREMENTS[3].text]
      })

      // ...then ONE batched judge call for only the undecided/missing items, surfaced to the student
      const coverage = await applySpecCoverage({ ...deps, plan, summary: built })
      assert.equal(fake.calls.judge, 1, 'one judge call')
      assert.ok(/^R2\. /m.test(fake.prompts.judge) && /^R4\. /m.test(fake.prompts.judge))
      assert.ok(!/^R1\. /m.test(fake.prompts.judge), 'decided items are not re-judged')
      assert.deepEqual(coverage, { covered: 4, total: 6, missing: [REQUIREMENTS[1].text, REQUIREMENTS[3].text] })
      assert.deepEqual(readCoverageSummary(built.folderPath), coverage, '.coverage.json beside the files')
      assert.equal(readCoverageReport(built.folderPath)?.studentSteps[0], REQUIREMENTS[6].text)
      assert.ok(built.humanSteps[0].startsWith("Covers 4/6 of the assignment's requirements — missing: Compare the carbon tax"))
      assert.ok(built.humanSteps.some((s) => s === `From the instructions: ${REQUIREMENTS[6].text}`), 'logistics become a student step')
      assert.ok(logs.some((l) => l.startsWith('[Coverage] covers 4/6 — missing: Compare the carbon tax')))

      // A complete deck: the deterministic pass is decisive → no judge call
      const complete: DeliverableBlueprint = {
        ...stored,
        slides: [
          ...stored.slides.slice(0, 5),
          { heading: 'Cap-and-trade as the alternative', bullets: ['Compare: a cap fixes quantity, a carbon tax fixes price'], speakerNotes: notes('the trade-off') },
          { heading: 'Recommended revenue recycling design', bullets: ['Dividends or rebates to households'], speakerNotes: notes('the recommendation') }
        ]
      }
      const judgeBefore = fake.calls.judge
      const full = await checkSpecCoverage({ ...deps, requirements: plan.requirements, blueprint: complete })
      assert.equal(fake.calls.judge, judgeBefore, 'judge skipped when every item is decided')
      assert.deepEqual(full.summary, { covered: 6, total: 6, missing: [] })

      // 5. Graceful degradation: model failure or no spec → null, never a thrown error
      fake.failExtraction.current = true
      const failed = await prepareSpecPlan({ ...deps, assignmentTitle: 'Essay 9', pageText: `${PAGE_TEXT} changed`, snippets: [], cacheDir })
      assert.equal(failed, null)
      assert.ok(logs.some((l) => l.includes('[Coverage] Requirement extraction failed')))
      const callsBefore = fake.calls.extract
      const none = await prepareSpecPlan({ ...deps, assignmentTitle: 'Quiz 3', pageText: 'Start quiz', snippets: [], cacheDir })
      assert.equal(none, null)
      assert.equal(fake.calls.extract, callsBefore, 'no spec → no model call')
      assert.ok(logs.some((l) => l.startsWith('[Coverage] No assignment instructions found')))
      assert.equal(await applySpecCoverage({ ...deps, plan: null, summary: built }), null)

      // Logistics-only requirement lists don't produce a fake "0/0" line
      const onlySteps: SpecRequirement[] = [{ id: 'R1', text: 'Email the instructor your topic', kind: 'logistics' }]
      assert.equal(buildRequirementsChecklistBlock(onlySteps), '')
    } finally {
      fake.close()
      rmSync(cacheDir, { recursive: true, force: true })
      rmSync(baseDir, { recursive: true, force: true })
    }
  }
}
