/**
 * Write + Check for open writing (discussion posts, journals, short answers): the prompt is cut out
 * of the topic page, turned into a requirement list (spec-coverage, ≤1 cached Lite call), the post
 * is steered with it, then checked for coverage, specificity (does it name course material it read?)
 * and length; the scorecard's write line uses those instead of "not measured".
 * Synthetic, generic fixtures (several LMS layouts); every model call goes to a local fake Gemini
 * server — zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectOpenWritingTask } from '../../electron/services/autofill/portal/writing/open-writing'
import { checkCoverageDeterministic, type SpecSourceCandidate } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import {
  buildWritingRequirementsContext,
  checkWritingSpecificity,
  checkWrittenPost,
  extractStudentStepsFromPrompt,
  extractWritingPrompt,
  isWritingStudentStep,
  parseGroundingBlock,
  prepareWritingPlan,
  splitWrittenPost,
  writingLengthTarget,
  writtenPostBlueprint
} from '../../electron/services/autofill/portal/writing/writing-coverage'
import { evidenceFromTaskRun, scoreStages, type FlightEventLike } from '../../electron/services/autofill/quality/scorecard'
import type { TestSuite } from './suites'

const TITLE = 'Week 9: What Surprised You Most? (Discussion Post)'
const COURSE = 'BIOL 210: Marine Ecology'
const QUESTION = 'What surprised you most in this unit, and how does it connect to a concept from class such as coral bleaching?'

/** Layout A: side navigation, availability lines, prompt, compose button, then classmates' threads. */
const PAGE_THREADED = [
  'skip to main content',
  COURSE,
  'Content', 'Assignments', 'Discussions', 'Grades', 'Classlist',
  'Expand side panel Collapse side panel',
  'Discussions List View Topic',
  // A placeholder containing "]" must not leak the marker into the prompt
  ` [[INPUT id="af_1" type="search" placeholder="Search Unit 9: [Discussion Title] topic"]] ${TITLE}`,
  'Due on Mar 6, 2026 11:59 PM',
  'Available on Mar 1, 2026 12:01 AM',
  'Access restricted before availability starts.',
  'Show Description',
  'Answer the question of the week:',
  QUESTION,
  'Make up a title for your post. Your initial post should be at least 200 words.',
  'Reply to at least two classmates by Sunday. Click "Post" when you are done.',
  'Start a New Thread',
  'Filter by:',
  'Sort by:',
  'Sea Turtles',
  'Jordan Lee posted Mar 3, 2026 9:30 AM',
  'What surprised me most was how far sea turtles migrate between nesting beaches every single season.',
  '0 Replies'
].join('\n')

/** Layout B: prompt, a bare "Reply" button, then replies with author + date lines (no "posted"). */
const PAGE_REPLY_LIST = [
  'Modules', 'Grades',
  'Reflection Journal 3',
  'Write a reflection on the field trip in 3-5 sentences. You may comment on other students\' entries if you like.',
  'Reply',
  'Sam Rivera',
  'Mar 2 9:12am',
  'The tide pools were my favorite part of the whole trip because the anemones closed when touched.'
].join('\n')

/** Layout C: the compose button sits ABOVE the prompt; posts follow a "Posted by" header. */
const PAGE_BUTTON_FIRST = [
  'Forum', 'Add discussion topic',
  'Introduce yourself: share your major, one goal for this course, and a fun fact about you.',
  'Respond to two peers\' introductions.',
  'Posted by Alex Kim on Mar 1, 2026, 10:02',
  'Hi everyone, I am a marine biology major and I love diving.'
].join('\n')

const GROUNDING_BLOCK = [
  `<course_materials course="${COURSE}">`,
  '[Source 1 | slides] Week 8 Lecture - Coral Bleaching and Ocean Warming',
  'Coral bleaching happens when corals expel their symbiotic algae under heat stress. The Degree Heating Weeks index measures ' +
    'accumulated heat stress; above 8 DHW widespread mortality is expected. The Great Barrier Reef lost about 50% of its shallow-water ' +
    'coral cover between 1995 and 2017. Recovery takes ten to fifteen years without further heat waves.',
  '',
  '[Source 2 | syllabus] BIOL 210 Syllabus',
  'Week 7: Kelp forests. Week 8: Coral reefs and bleaching. Week 9: Ocean acidification. Office hours Tuesday.',
  '</course_materials>'
].join('\n')

const REQUIREMENTS = [
  { id: 'a', text: 'Explain what surprised you most in this unit', kind: 'content' },
  { id: 'b', text: 'Connect the surprise to a concept from class such as coral bleaching', kind: 'content' },
  { id: 'c', text: 'Write at least 200 words', kind: 'format' },
  { id: 'd', text: 'Make up a title for your post', kind: 'format' },
  { id: 'e', text: 'Reply to at least two classmates', kind: 'content' },
  { id: 'f', text: 'Click Post when you are done', kind: 'logistics' }
]

const SNIPPETS: SpecSourceCandidate[] = [
  { title: 'Week 9: Lecture Video and Project Guidelines', sourceKind: 'reading', excerpt: 'Your final project must include a poster and at least five sources. Projects are graded on criteria. '.repeat(4) },
  { title: 'Discussion Participation Rubric', sourceKind: 'rubric', excerpt: 'Criteria: the initial post must answer every part of the question (5 points) and should connect to course material (5 points). '.repeat(3) }
]

const SPECIFIC_BODY = [
  'What surprised me most in this unit was how quickly a reef can turn white. I expected coral damage to take decades, but the ' +
    'surprise for me was that a single hot summer can push a reef past the point where the corals expel their algae and start to starve.',
  'In the Week 8 lecture on coral bleaching and ocean warming we saw the Degree Heating Weeks index, and above 8 DHW widespread ' +
    'mortality is expected. That concept connects directly to my surprise: the Great Barrier Reef lost about 50% of its shallow-water ' +
    'coral cover, mostly during back-to-back heat waves, and recovery takes ten to fifteen years if the water stays cool.',
  'This changed how I think about conservation. Protecting reefs is not only about fishing rules or pollution; it is about how much heat ' +
    'stress builds up each season. I now read ocean temperature reports differently, because a few weeks of extra warmth can undo years ' +
    'of growth. I would like to learn whether some corals tolerate heat better and could help reefs recover faster in the future, and ' +
    'whether restoration projects should focus on those species first so that the reef keeps its structure while the climate keeps warming.'
].join('\n\n')

const GENERIC_BODY =
  'What surprised me most in this unit is how important marine ecosystems are for the planet. Climate change affects everything, ' +
  'and coral bleaching is a big problem. We must protect the oceans for future generations and balance human needs with nature. ' +
  'Overall, this unit taught me that conservation matters and that everyone can make a difference.'

interface FakeGemini {
  port: number
  calls: { extract: number; judge: number }
  prompts: { extract: string; judge: string }
  close: () => void
}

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

async function startFakeGemini(): Promise<FakeGemini> {
  const calls = { extract: 0, judge: 0 }
  const prompts = { extract: '', judge: '' }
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
        prompts.extract = text
        reply(res, { requirements: REQUIREMENTS })
      } else if (text.includes('strict teaching assistant')) {
        calls.judge++
        prompts.judge = text
        const ids = [...text.matchAll(/^(R\d+)\. /gm)].map((m) => m[1])
        reply(res, { results: ids.map((id) => ({ id, status: 'missing', where: '' })) })
      } else {
        res.writeHead(500)
        res.end('unexpected call')
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  return { port: (srv.address() as { port: number }).port, calls, prompts, close: () => srv.close() }
}

function promptExtractionUnits(): void {
  const a = extractWritingPrompt(PAGE_THREADED)
  assert.ok(a.includes(QUESTION), 'layout A: the question is in the prompt')
  assert.ok(a.includes('at least 200 words') && a.includes('Reply to at least two classmates'))
  assert.ok(!/sea turtles migrate/.test(a), "layout A: classmates' posts are not part of the prompt")
  assert.ok(!/^(Grades|Classlist|Due on|Access restricted)/m.test(a), 'layout A: navigation and availability lines dropped')
  assert.ok(!a.includes('[[INPUT'), 'field markers dropped')

  const b = extractWritingPrompt(PAGE_REPLY_LIST)
  assert.ok(b.includes('3-5 sentences'), 'layout B: prompt found')
  assert.ok(!/tide pools/.test(b), 'layout B: replies after the Reply button excluded')

  const c = extractWritingPrompt(PAGE_BUTTON_FIRST)
  assert.ok(c.includes('Introduce yourself') && c.includes("Respond to two peers' introductions"), 'layout C: prompt after the compose button')
  assert.ok(!/diving/.test(c), 'layout C: posts after "Posted by" excluded')

  // Student-only steps, stated plainly; optional replies say so
  assert.deepEqual(extractStudentStepsFromPrompt(a), ['reply to 2 classmates'])
  assert.deepEqual(extractStudentStepsFromPrompt(b), ['(optional) follow up with classmates'])
  assert.deepEqual(extractStudentStepsFromPrompt(c), ['reply to 2 peers'])
  assert.deepEqual(extractStudentStepsFromPrompt(QUESTION), [], 'a plain question has no student steps')
  assert.ok(isWritingStudentStep('Reply to at least two classmates'))
  assert.ok(!isWritingStudentStep('Explain what surprised you most in this unit'))

  // Length: explicit words / sentences honored; otherwise a default for the kind of writing
  const discussion = detectOpenWritingTask({ title: TITLE })
  assert.equal(discussion.kind, 'discussion')
  const la = writingLengthTarget(discussion, [a])
  assert.deepEqual([la.explicit, la.words?.min, la.label], [true, 200, 'at least 200 words'])
  const lb = writingLengthTarget(detectOpenWritingTask({ title: 'Reflection Journal 3' }), [b])
  assert.deepEqual([lb.explicit, lb.sentences?.min, lb.sentences?.max], [true, 3, 5])
  const lc = writingLengthTarget(discussion, [QUESTION])
  assert.deepEqual([lc.explicit, lc.label], [false, '150–250 words'])

  // Grounding block → sources with their text
  const sources = parseGroundingBlock(GROUNDING_BLOCK)
  assert.deepEqual(sources.map((s) => [s.title, s.sourceKind]), [
    ['Week 8 Lecture - Coral Bleaching and Ocean Warming', 'slides'],
    ['BIOL 210 Syllabus', 'syllabus']
  ])
  assert.ok(sources[0].text.startsWith('Coral bleaching happens') && !sources[0].text.includes('[Source 2'))
}

function specificityUnits(): void {
  const sources = parseGroundingBlock(GROUNDING_BLOCK)
  const base = { sources, promptText: extractWritingPrompt(PAGE_THREADED), assignmentTitle: TITLE, course: COURSE }
  const specific = checkWritingSpecificity({ ...base, text: SPECIFIC_BODY })
  assert.ok(specific.specific && specific.measurable, specific.reason)
  assert.ok(specific.matched.some((m) => m.includes('week 8')), `names the Week 8 lecture: ${specific.matched.join(' | ')}`)
  assert.ok(specific.matched.some((m) => m.includes('Degree Heating Weeks') || m.includes('Great Barrier Reef')), 'names a concrete case')

  // The live failure pattern: on topic, names course concepts in lower case, but no reading/lecture/detail
  const generic = checkWritingSpecificity({ ...base, text: GENERIC_BODY })
  assert.equal(generic.specific, false, `generic post flagged: ${generic.matched.join(' | ')}`)
  // The syllabus is background, not a citable source: only the lecture counts (course-span.ts)
  assert.match(generic.reason, /^generic — names no reading, lecture or detail from the 1 course source /)
  assert.equal(generic.sourcesAvailable, 1)

  // Only the detail counts — a figure, a proper name, or a lecture referred to by its topic
  assert.ok(checkWritingSpecificity({ ...base, text: 'About 50% of the shallow reef was lost, which shocked me.' }).specific, 'a figure from the source')
  assert.ok(
    checkWritingSpecificity({ ...base, text: 'The lecture on coral bleaching and ocean warming changed my mind.' }).specific,
    'a lecture referred to by its topic'
  )
  // Words the prompt already uses never count as a reference (the prompt mentions coral bleaching)
  assert.equal(checkWritingSpecificity({ ...base, text: 'Coral bleaching surprised me. The unit was about coral bleaching.' }).specific, false)
  // The assignment's own unit ("Week 9" discussion) counts only when the post names the material
  const ownUnit = (text: string) =>
    checkWritingSpecificity({ sources: [{ title: 'Week 9 Notes', sourceKind: 'reading', text: 'Ocean acidification lowers pH.' }], assignmentTitle: TITLE, text }).specific
  assert.equal(ownUnit('In this Week 9 discussion I want to say a lot.'), false)
  assert.equal(ownUnit('The Week 9 notes changed how I see acidity.'), true)
  const none = checkWritingSpecificity({ ...base, sources: [], text: SPECIFIC_BODY })
  assert.deepEqual([none.specific, none.measurable], [false, false])
}

function postShapeUnits(): void {
  assert.deepEqual(
    splitWrittenPost([
      { label: 'Subject', value: 'Heat stress surprised me' },
      { label: 'Message', value: SPECIFIC_BODY }
    ]),
    { subject: 'Heat stress surprised me', body: SPECIFIC_BODY }
  )
  assert.deepEqual(splitWrittenPost([{ label: 'Your answer', value: GENERIC_BODY }]), { subject: '', body: GENERIC_BODY })
  const task = detectOpenWritingTask({ title: TITLE })
  const bp = writtenPostBlueprint('Title', SPECIFIC_BODY, task)
  assert.equal(bp.sections.length, 3, 'one section per paragraph')
  // Paragraph and sentence counts are checked deterministically (universal prose structure)
  const rules = checkCoverageDeterministic(
    [
      { id: 'R1', text: 'Write two to three paragraphs', kind: 'format' },
      { id: 'R2', text: 'Answer in 3-5 sentences', kind: 'format' },
      { id: 'R3', text: 'Write at least 300 words', kind: 'format' },
      { id: 'R4', text: 'Write 150-250 words', kind: 'format' }
    ],
    bp
  )
  assert.deepEqual(
    rules.map((r) => r.status),
    ['covered', 'partial', 'partial', 'covered'],
    rules.map((r) => `${r.req.id} ${r.status} ${r.where}`).join(' | ')
  )
}

function scorecardUnits(): void {
  const run = (events: FlightEventLike[]) =>
    scoreStages(
      evidenceFromTaskRun({
        title: TITLE,
        course: COURSE,
        dueLabel: 'Mar 6',
        completionMode: 'fill-and-review',
        events: [{ event: 'task_open' }, { event: 'writing_reveal', outcome: 'revealed' }, ...events],
        finalStatus: 'ready-review',
        note: 'Drafted your discussion post in the editor (2 boxes) — nothing was posted.',
        filledCount: 2,
        totalFields: 2
      })
    ).lines.find((l) => l.stage === 'write')!
  const check = (o: Record<string, unknown>): FlightEventLike => ({
    event: 'writing_check',
    specific: true,
    measurable: true,
    matched: ['"Week 8 Lecture" (week 8)'],
    sourcesAvailable: 2,
    words: 230,
    length: 'at least 200 words',
    explicitLength: true,
    lengthOk: true,
    ...o
  })
  const pass = run([{ event: 'spec_coverage', covered: 3, total: 3, missing: [] }, check({})])
  assert.equal(pass.result, 'pass', pass.reason)
  assert.match(pass.reason, /covers 3\/3 prompt requirements; specific: "Week 8 Lecture"/)

  const generic = run([{ event: 'spec_coverage', covered: 3, total: 3, missing: [] }, check({ specific: false, matched: [] })])
  assert.deepEqual([generic.result, generic.bucket], ['warn', 'B'], generic.reason)
  assert.match(generic.reason, /^generic — names no reading, lecture or detail from the 2 course sources it read/)

  const missing = run([{ event: 'spec_coverage', covered: 2, total: 3, missing: ['Connect the surprise to a concept'] }, check({})])
  assert.deepEqual([missing.result, missing.bucket], ['fail', 'B'])
  assert.match(missing.reason, /^covers 2\/3 — missing: Connect the surprise/)

  const short = run([{ event: 'spec_coverage', covered: 3, total: 3, missing: [] }, check({ words: 90, lengthOk: false })])
  assert.equal(short.result, 'warn')
  assert.match(short.reason, /90 words vs asked at least 200 words/)

  const unmeasured = run([check({})])
  assert.deepEqual([unmeasured.result, unmeasured.bucket], ['warn', 'A'])
  assert.match(unmeasured.reason, /requirement coverage not measured/)
  assert.doesNotMatch(unmeasured.reason, /N\/A/)
}

export const suite: TestSuite = {
  name: 'Writing quality (prompt → requirement list → steer → coverage + specificity check → scorecard)',
  run: async () => {
    promptExtractionUnits()
    specificityUnits()
    postShapeUnits()
    scorecardUnits()

    const fake = await startFakeGemini()
    const cacheDir = mkdtempSync(join(tmpdir(), 'writing-cov-cache-'))
    const logs: string[] = []
    const deps = {
      apiKey: 'AIzaFAKE-writing-quality-key',
      signal: AbortSignal.timeout(20_000),
      onLog: (_lvl: 'info' | 'warn', msg: string) => logs.push(msg),
      endpointOverride: { gemini: `http://127.0.0.1:${fake.port}` }
    }
    const task = detectOpenWritingTask({ title: TITLE, itemType: 'Discussion' })
    try {
      // 1. Plan: one Lite extraction call over the PROMPT (not the thread list), cached
      const planParams = {
        ...deps,
        task,
        assignmentTitle: TITLE,
        pageText: PAGE_THREADED,
        groundingBlock: GROUNDING_BLOCK,
        groundedTitles: ['Week 8 Lecture - Coral Bleaching and Ocean Warming', 'BIOL 210 Syllabus'],
        snippets: SNIPPETS,
        cacheDir
      }
      const plan = await prepareWritingPlan(planParams)
      assert.equal(fake.calls.extract, 1, 'one extraction call')
      assert.ok(fake.prompts.extract.includes(QUESTION), 'extraction reads the prompt')
      assert.ok(!fake.prompts.extract.includes('sea turtles'), "classmates' posts never reach the requirement extractor")
      assert.ok(fake.prompts.extract.includes('Discussion Participation Rubric'), 'a discussion rubric is part of the spec')
      assert.ok(!fake.prompts.extract.includes('final project must include'), "a project's guidelines sharing the week number are not")
      const again = await prepareWritingPlan(planParams)
      assert.equal(fake.calls.extract, 1, 'cache hit: zero calls')
      assert.equal(again.spec?.fromCache, true)

      // Student steps: "reply to classmates" moved out of the content list; posting mechanics dropped
      const kinds = Object.fromEntries(plan.requirements.map((r) => [r.text, r.kind]))
      assert.equal(kinds['Reply to at least two classmates'], 'logistics')
      assert.equal(kinds['Explain what surprised you most in this unit'], 'content')
      assert.deepEqual(plan.studentSteps, ['reply to 2 classmates'])
      assert.deepEqual([plan.length.explicit, plan.length.label], [true, 'at least 200 words'])
      assert.equal(plan.sources.length, 2)
      assert.ok(logs.some((l) => l.startsWith('[Writing] Plan: 4 requirement(s) from the prompt · length at least 200 words (asked) · 1 citable course source(s) (+1 syllabus/admin page(s) for background) · student steps: reply to 2 classmates')))

      // 2. Steer: checklist + explicit length + specificity with the real source titles + student steps
      const ctx = buildWritingRequirementsContext(plan, task)
      assert.ok(ctx.startsWith('<writing_requirements>') && ctx.endsWith('</writing_requirements>'))
      assert.ok(/R1\. \[content\] Explain what surprised you most/.test(ctx))
      assert.ok(!/\[content\] Reply to at least two classmates/.test(ctx), 'student steps are not content to write')
      assert.ok(ctx.includes('Length: the prompt asks for at least 200 words'))
      assert.ok(ctx.includes('"Week 8 Lecture - Coral Bleaching and Ocean Warming"'), 'names the grounded sources')
      assert.ok(/never invent a reading/.test(ctx))
      assert.ok(ctx.includes('Not part of this post') && ctx.includes('reply to 2 classmates'))
      assert.equal(buildWritingRequirementsContext(plan, { isWriting: false, kind: null, reason: '' }), '')
      // No stated length: the requirements block stays silent (the writing-style block owns the
      // default, from the student's past posts) so the model never gets two word counts.
      const noLength = buildWritingRequirementsContext({ ...plan, requirements: [], length: writingLengthTarget(task, [QUESTION]) }, task)
      assert.ok(!/Length:/.test(noLength), 'no competing default length line')

      // 3. Check, specific complete post: all decided by rules → no judge call
      const good = await checkWrittenPost({ ...deps, plan, task, subject: 'Heat stress surprised me', body: SPECIFIC_BODY, assignmentTitle: TITLE, course: COURSE })
      assert.ok(good)
      assert.equal(fake.calls.judge, 0, 'deterministic pass decided everything')
      assert.deepEqual(good.coverage, { covered: 4, total: 4, missing: [] })
      assert.equal(good.specificity.specific, true)
      assert.equal(good.lengthOk, true)
      assert.equal(good.notePhrase, "Covers 4/4 of the prompt's requirements. Still for you: reply to 2 classmates.")
      assert.equal(good.event.specific, true)
      assert.ok(good.log.some((l) => l.text === '[Coverage] covers 4/4 (word-match check)'))

      // Generic, short, untitled post: one judge call for the undecided item; generic + length flagged
      const bad = await checkWrittenPost({ ...deps, plan, task, subject: '', body: GENERIC_BODY, assignmentTitle: TITLE, course: COURSE })
      assert.ok(bad)
      assert.equal(fake.calls.judge, 1, 'at most one judge call')
      assert.ok(/^R\d+\. Connect the surprise/m.test(fake.prompts.judge), 'the undecided content item is judged')
      assert.ok(!/Write at least 200 words/.test(fake.prompts.judge), 'counted items are never sent to the judge')
      assert.equal(bad.coverage?.covered, 1)
      assert.equal(bad.coverage?.total, 4)
      assert.ok(bad.coverage?.missing.includes('Make up a title for your post'), 'no subject → title requirement missing')
      assert.equal(bad.specificity.specific, false)
      assert.equal(bad.lengthOk, false)
      assert.match(bad.notePhrase, /^Covers 1\/4 of the prompt's requirements — missing: .+ \(\+2 more\)\. Generic — add a specific reading or lecture before posting\. Length \d+ words \(asked at least 200 words\)\. Still for you: reply to 2 classmates\.$/)
      assert.ok(bad.humanSteps.includes('Still for you: reply to 2 classmates.'))
      assert.ok(bad.humanSteps.includes('Name a specific reading, lecture or example from the course before you post.'))

      // No plan (extraction unavailable): specificity and length still measured, coverage honestly absent
      const noPlan = await checkWrittenPost({ ...deps, apiKey: '', plan: null, task, subject: 'x', body: GENERIC_BODY, assignmentTitle: TITLE })
      assert.equal(noPlan?.coverage, null)
      assert.equal(noPlan?.specificity.measurable, false)
      assert.ok(noPlan?.log.some((l) => l.text.startsWith('[Coverage] No requirement list')))
      assert.equal(await checkWrittenPost({ ...deps, plan, task, subject: 'x', body: '  ', assignmentTitle: TITLE }), null, 'nothing written → no check')
    } finally {
      fake.close()
      rmSync(cacheDir, { recursive: true, force: true })
    }
  }
}
