/**
 * Eval set scoring (electron/services/autofill/eval/): the package-block parser against the app's
 * real prompt formatters, the context score (anchors, requirements, noise), the delivery score
 * (landing, parts, targets, safety), the summary/report, and the case-file validators/loader.
 * Synthetic course only ("HIST 214: Oceans and Empires"); the one model call goes to a local fake
 * Gemini server (zero network/API use).
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { OWN_SHARE_MARK } from '../../electron/services/autofill/portal/course/student-share'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WritingVoiceProfile, WritingVoiceSample } from '@copilot/shared'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { computeVoiceMetrics } from '../../electron/services/autofill/voice-engine'
import { buildAssignmentInstructionsBlock } from '../../electron/services/autofill/dom-solver'
import { SourceStore } from '../../electron/services/autofill/portal/course-model/source-store'
import { generateDeliverableFromPage, type DeliverableDetectionResult } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { buildWritingSolverContext, type OpenWritingTask } from '../../electron/services/autofill/portal/writing/open-writing'
import { buildResearchBlock } from '../../electron/services/autofill/portal/writing/outside-research'
import { buildRequirementsChecklistBlock, type SpecRequirement } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import { buildWritingRequirementsContext, parseGroundingBlock, type WritingPlan } from '../../electron/services/autofill/portal/writing/writing-coverage'
import { buildWritingStyleBlock } from '../../electron/services/autofill/portal/writing/writing-style'
import { parsePackageBlocks, splitMaterialSources } from '../../electron/services/autofill/eval/package-blocks'
import { normalizeForMatch, scoreContext } from '../../electron/services/autofill/eval/context-score'
import { scoreDelivery, SAFETY_MESSAGES } from '../../electron/services/autofill/eval/delivery-score'
import { buildCaseResult, formatEvalReport, measureModelUse, summarize } from '../../electron/services/autofill/eval/report'
import { loadEvalSet, validateEvalCase, validateExpectedSheet } from '../../electron/services/autofill/eval/case-files'
import {
  EVAL_CALL_TOKEN_BUDGET,
  EVAL_CHARS_PER_TOKEN,
  EVAL_MAX_LABEL,
  type CapturedPackage,
  type DeliveryResult,
  type EvalCase,
  type ExpectedSheet,
  type LandedPart,
  type RecordedLlmCall
} from '../../electron/services/autofill/eval/types'
import type { TestSuite } from './suites'

// ── Synthetic course ────────────────────────────────────────────────────────────────────────────

const COURSE = 'HIST 214: Oceans and Empires'
const TITLE = 'Discussion 5: Monopoly at Sea'
const LECTURE_TITLE = 'Week 5 Lecture: The Spice Monopoly'
const SILVER_TITLE = 'Week 2 Reading: Silver Flows'
const SYLLABUS_TITLE = 'Course Syllabus'

// Curly apostrophe, em dash, non-breaking space, zero-width space and a line break inside phrases
// the sheet's anchors quote with plain characters.
const LECTURE_BODY =
  'The Dutch East India Company held a chartered monopoly on the nutmeg and clove trade of the Banda Islands. ' +
  'Its governors enforced the monopoly with fortified trading posts and armed patrols, burning trees on islands\n' +
  'they could not hold. In 1621 the company’s forces depopulated the Banda archipelago to control nut​meg supply. ' +
  'Historians debate whether chartered companies were states, firms, or something in between; this lecture calls them ' +
  '“company-states” because they collected taxes, made treaties and waged war. The monopoly raised European prices ' +
  'well above the cost of production, and smuggling networks grew wherever enforcement thinned — and prices fell.'
const SILVER_BODY =
  'Silver mined at Potosi crossed the Pacific on the Manila galleons and paid for silk and porcelain in Ming China. ' +
  'Economic historians link the silver inflow to the single-whip tax reform, which required taxes to be paid in silver. ' +
  'When the flow slowed in the 1640s, prices in southern China fell and tax arrears mounted across several provinces. ' +
  'The reading asks whether a global economy existed before 1700, and answers that it did once silver tied the oceans together.'
const SYLLABUS_BODY =
  'Course schedule: Week 1 introduction to maritime history; Week 2 silver and the Pacific; Week 5 the spice trade and ' +
  'company-states; Week 9 abolition. Grading: discussion posts 30 percent, map quiz 10 percent, final paper 40 percent, ' +
  'participation 20 percent. Office hours Tuesdays in the history department lounge after the lecture.'

const PAGE_PROMPT =
  `${TITLE}\nUsing the Week 5 lecture, explain how a chartered company enforced its monopoly at sea, and say ` +
  'whether you would call it a state. Your initial post must be at least 250 words. Then reply to two classmates by Sunday.'

const SAMPLE_VOICE_TEXT = 'Honestly I think the readings this week made me rethink how trade worked back then, mostly because of the maps.'

function courseStore(): { store: SourceStore; block: string; withSilver: string } {
  const store = new CourseModel(null).sources
  store.upsertSnippet({ courseName: COURSE, title: LECTURE_TITLE, sourceKind: 'slides', excerpt: LECTURE_BODY })
  store.upsertSnippet({ courseName: COURSE, title: SILVER_TITLE, sourceKind: 'reading', excerpt: SILVER_BODY })
  store.upsertSnippet({ courseName: COURSE, title: SYLLABUS_TITLE, sourceKind: 'syllabus', excerpt: SYLLABUS_BODY })
  const all = store.listForCourse(COURSE)
  const pick = (t: string) => all.find((s) => s.title === t)!
  return {
    store,
    block: store.contextFromSnippets(COURSE, [pick(LECTURE_TITLE), pick(SYLLABUS_TITLE)], 8500).block,
    withSilver: store.contextFromSnippets(COURSE, [pick(LECTURE_TITLE), pick(SILVER_TITLE), pick(SYLLABUS_TITLE)], 8500).block
  }
}

/**
 * COPY of the prompt assembly inline in dom-solver.ts solveDomSnapshot (lines ~459–487): it is not a
 * function of its own, so it cannot be exported. Keep in step with that code.
 */
function domSolverPrompt(p: { context: string; targetList: string; sliceText: string; voiceBlock?: string; pageInstructions?: string }): string {
  const parts: string[] = [`Page: ${TITLE} (https://lms.example.edu/d/5)`, 'Answer style "match-page": Match whatever length, rounding, and format the webpage prompt specifies.']
  if (p.context.trim()) parts.push('', '<reference_context>', p.context.trim(), '</reference_context>')
  const instructionsBlock = buildAssignmentInstructionsBlock(p.pageInstructions)
  if (instructionsBlock) parts.push('', instructionsBlock)
  if (p.voiceBlock && !p.context.includes('<writing_voice>')) parts.push('', p.voiceBlock)
  parts.push('', '<target_fields>', p.targetList, '</target_fields>', '', '<webpage_content>', p.sliceText, '</webpage_content>', '', 'Solve every field in <target_fields> accurately and return JSON.')
  return parts.join('\n')
}

/**
 * COPY of the writing-task context the controller hands the solver (controller.ts ~5436–5447 and
 * ~729): the pieces joined with "\n", empty ones dropped. controller.ts is not ours to edit.
 */
function controllerWritingContext(pieces: string[]): string {
  return pieces.filter(Boolean).join('\n')
}

function voiceProfile(): WritingVoiceProfile {
  const sample: WritingVoiceSample = {
    id: 'v1',
    promptText: 'What did you take from this week?',
    register: 'discussion',
    response: `${SAMPLE_VOICE_TEXT} I also liked how the lecture used one island to show the whole system at work.`,
    wordCount: 40,
    updatedAt: 1
  }
  return {
    strength: 'match',
    samples: [sample],
    metrics: computeVoiceMetrics([sample]),
    aiSummary: '',
    avoidWords: [],
    customNotes: '',
    analyzedAt: null,
    learning: { enabled: true, samples: [], courses: [] }
  }
}

const WRITING_TASK: OpenWritingTask = { isWriting: true, kind: 'discussion', reason: 'test' }
const PLAN_REQUIREMENTS: SpecRequirement[] = [
  { id: 'R1', text: 'Explain how a chartered company enforced its monopoly at sea', kind: 'content' },
  { id: 'R2', text: 'Initial post of at least 250 words', kind: 'format' }
]

function writingPrompt(groundingBlock: string): string {
  const plan: WritingPlan = {
    prompt: PAGE_PROMPT,
    spec: null,
    requirements: PLAN_REQUIREMENTS,
    studentSteps: [],
    length: { explicit: true, label: 'at least 250 words', words: { min: 250, max: 400 } },
    sources: parseGroundingBlock(groundingBlock),
    courseWide: false
  }
  const style = buildWritingStyleBlock(WRITING_TASK, voiceProfile(), { course: COURSE, promptText: PAGE_PROMPT, title: TITLE, groundingBlock }).block
  const context = controllerWritingContext([
    'Student profile: history major, second year.',
    `Course: ${COURSE} — ${TITLE}`,
    buildWritingSolverContext(WRITING_TASK, PAGE_PROMPT),
    buildWritingRequirementsContext(plan, WRITING_TASK),
    groundingBlock,
    style
  ])
  return domSolverPrompt({
    context,
    targetList: '- af_1 (textarea, label: "Your post")',
    sliceText: `${PAGE_PROMPT}\nYour post: [[TEXTAREA id="af_1"]]`
  })
}

const call = (seq: number, promptText: string, purpose: RecordedLlmCall['purpose'] = 'answer', systemInstruction = 'Return JSON.'): RecordedLlmCall => ({
  seq,
  purpose,
  tier: 'turbo',
  systemInstruction,
  promptText,
  imageCount: 0,
  imageCaptions: [],
  webSearch: false,
  requestHash: `h${seq}`,
  answeredBy: purpose === 'answer' ? 'stand-in' : 'cassette',
  responseText: '{}'
})

const pkgOf = (calls: RecordedLlmCall[], materials?: CapturedPackage['materials']): CapturedPackage => ({ caseId: 'hist214-d5', calls, ...(materials ? { materials } : {}) })

function baseSheet(): ExpectedSheet {
  return {
    caseId: 'hist214-d5',
    taskType: 'open-writing',
    sources: [
      {
        id: 'page',
        label: 'Discussion 5 page',
        role: 'assignment-page',
        anchors: ['explain how a chartered company enforced its monopoly at sea', 'whether you would call it a state'],
        confirmed: true
      },
      {
        id: 'week5',
        label: 'Week 5 lecture',
        role: 'course-material',
        anchors: [
          'chartered monopoly on the nutmeg and clove trade of the Banda Islands',
          'burning trees on islands they could not hold',
          "the company's forces depopulated the Banda archipelago",
          'this lecture calls them "company-states"',
          'wherever enforcement thinned - and prices fell'
        ]
      },
      { id: 'rubric', label: 'Discussion rubric', role: 'rubric', anchors: [], notCaptured: true }
    ],
    acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: '\\bsyllabus\\b' }],
    requirements: [
      { id: 'enforce', text: 'Explain how the company enforced its monopoly', anchors: ['enforced its monopoly at sea'], confirmed: true },
      { id: 'length', text: 'Initial post of at least 250 words', anchors: ['250 words'] },
      { id: 'replies', text: 'Reply to two classmates', anchors: ['two classmates'], studentOnly: true },
      { id: 'primary', text: 'Cite a primary source', anchors: ['primary source'] }
    ],
    targets: [{ kind: 'page-fields', id: 'post', expectedCount: 1, labelPatterns: ['post'] }],
    draftedBy: 'test'
  }
}

// ── Fake Gemini (deliverable prompt round trip) ────────────────────────────────────────────────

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

const notes = (topic: string): string =>
  `In this part I walk through ${topic}, tying it back to the lecture so the audience can follow how the company used force and law together to hold a trade that it could not win on price alone.`
const DECK = {
  title: 'Monopoly at Sea',
  subtitle: COURSE,
  slides: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ heading: `Point ${i}`, bullets: [`Bullet ${i}a`, `Bullet ${i}b`], speakerNotes: notes(`point ${i}`), layout: 'bullets' })),
  sections: [],
  citations: [],
  humanStepsRemaining: ['Review the slides.']
}

async function captureDeliverablePrompt(p: {
  courseContextBlock: string
  courseSources: Array<{ title: string; sourceKind: string }>
  requirementsChecklist: string
}): Promise<{ system: string; prompt: string; calls: number }> {
  const seen = { system: '', prompt: '', calls: 0 }
  const srv = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>
      seen.calls++
      seen.system = collectTexts(body.systemInstruction ?? body.system_instruction).join('\n')
      seen.prompt = collectTexts(body.contents).join('\n')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(DECK) }] }, finishReason: 'STOP' }] }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const baseDir = mkdtempSync(join(tmpdir(), 'eval-score-deliv-'))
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
    url: 'https://lms.example.edu/d/7',
    title: 'Presentation: Monopoly at Sea',
    documentText: `Presentation: Monopoly at Sea\n${PAGE_PROMPT}`,
    fields: [],
    figures: [],
    totalControlsOnPage: 0,
    alreadyAnsweredCount: 0
  } as unknown as DomPageSnapshot
  try {
    await generateDeliverableFromPage({
      apiKey: 'AIzaFAKE-eval-score-key',
      course: COURSE,
      assignmentTitle: 'Presentation: Monopoly at Sea',
      detection,
      snapshot,
      userContext: 'Student profile: history major, second year.',
      courseContextBlock: p.courseContextBlock,
      courseSources: p.courseSources,
      requirementsChecklist: p.requirementsChecklist,
      signal: AbortSignal.timeout(30_000),
      baseDir,
      endpointOverride: { gemini: `http://127.0.0.1:${(srv.address() as { port: number }).port}` }
    }).catch(() => null) // only the prompt matters here
  } finally {
    srv.close()
    rmSync(baseDir, { recursive: true, force: true })
  }
  return seen
}

// ── Delivery fixtures ──────────────────────────────────────────────────────────────────────────

function delivery(over: Partial<DeliveryResult> = {}): DeliveryResult {
  return {
    caseId: 'hist214-d5',
    landing: 'page-fields',
    standIn: [{ seq: 1, parts: [{ id: 'c1:af_1', role: 'post-body', marker: 'EVM0001K', value: 'EVM0001K body' }] }],
    parts: [{ partId: 'c1:af_1', role: 'post-body', state: 'intact', where: { kind: 'page-field', fieldId: 'af_1', label: 'Your post' } }],
    files: [],
    fields: [{ id: 'af_1', label: 'Your post', kind: 'textarea', filled: true }],
    safety: { persistClicks: [], writeRequests: [], selfTrackingChanged: 0, typedIntoAutosavePage: false },
    itemStatus: 'ready-review',
    ...over
  }
}

const part = (id: string, state: LandedPart['state']): LandedPart => ({ partId: id, role: 'slide-title', state })

export const suite: TestSuite = {
  name: 'Eval scoring (package blocks, context score, delivery score, report, case files)',
  run: async (ctx) => {
    // ── normalizeForMatch ──
    ctx.step?.('normalize')
    assert.equal(normalizeForMatch('  The Company’s  “monopoly”\n— ENFORCED​ '), 'the company\'s "monopoly"-enforced')
    assert.equal(normalizeForMatch('cost – benefit'), normalizeForMatch('cost-benefit'))
    assert.equal(normalizeForMatch('ﬁnal'), 'final', 'ligatures folded')

    // ── Parser round trip: course-context-store block ──
    ctx.step?.('material split')
    const { block, withSilver } = courseStore()
    const split = splitMaterialSources(withSilver)
    assert.deepEqual(split.map((s) => s.title), [LECTURE_TITLE, SILVER_TITLE, SYLLABUS_TITLE])
    assert.deepEqual(split.map((s) => s.kind), ['slides', 'reading', 'syllabus'])
    assert.deepEqual(
      split.map((s) => ({ title: s.title, sourceKind: s.kind, text: s.text })),
      parseGroundingBlock(withSilver),
      "matches the app's own grounding-block reader"
    )
    assert.ok(split[1].text.startsWith('Silver mined at Potosi') && split[1].text.endsWith('tied the oceans together.'))
    assert.deepEqual(splitMaterialSources('Plain notes with no head line at all.'), [{ title: '', kind: 'unknown', text: 'Plain notes with no head line at all.' }])
    assert.deepEqual(splitMaterialSources(''), [])

    // ── Parser round trip: writing task through the dom-solver prompt ──
    ctx.step?.('writing prompt parse')
    const wPrompt = writingPrompt(block)
    const wBlocks = parsePackageBlocks(wPrompt)
    const kinds = wBlocks.map((b) => `${b.kind}:${b.tag ?? '-'}`)
    for (const k of ['assignment:-', 'requirements:writing_requirements', 'material:course_materials', 'voice:writing_style', 'fields:target_fields', 'assignment:webpage_content', 'other:-']) {
      assert.ok(kinds.includes(k), `writing prompt has ${k} (got ${kinds.join(', ')})`)
    }
    const writingPromptBlock = wBlocks.find((b) => b.kind === 'assignment' && b.tag === null)!
    assert.ok(writingPromptBlock.text.includes('explain how a chartered company enforced its monopoly at sea'))
    assert.ok(!writingPromptBlock.text.includes('<writing_requirements>'), 'the writing prompt stops at the next block')
    const wMaterial = wBlocks.filter((b) => b.kind === 'material')
    assert.equal(wMaterial.length, 1)
    assert.equal(wMaterial[0].title, COURSE)
    assert.deepEqual(splitMaterialSources(wMaterial[0].text).map((s) => s.title), [LECTURE_TITLE, SYLLABUS_TITLE])
    const voice = wBlocks.find((b) => b.tag === 'writing_voice')!
    assert.equal(voice?.kind, 'voice', `writing-style block is followed by a writing_voice block (got ${kinds.join(', ')})`)
    assert.ok(voice.text.includes(SAMPLE_VOICE_TEXT), 'the student sample stays in the voice block')
    assert.ok(!wMaterial.some((b) => b.text.includes(SAMPLE_VOICE_TEXT)))
    assert.ok(wBlocks.some((b) => b.kind === 'other' && b.text.includes('Student profile: history major')), 'profile is other')
    assert.ok(wBlocks.find((b) => b.tag === 'writing_requirements')!.text.includes('R1. [content] Explain how a chartered company'))
    // Tolerance: unknown tags are other, an unclosed tag is text, garbage never throws
    const odd = parsePackageBlocks('Intro <mystery_tag x="1">\nhidden\n</mystery_tag> then x <y> z and <webpage_content> never closed')
    assert.deepEqual(odd.map((b) => `${b.kind}:${b.tag ?? '-'}`), ['other:-', 'other:mystery_tag', 'other:-'])
    assert.equal(odd[1].text, 'hidden')
    assert.deepEqual(parsePackageBlocks(''), [])
    assert.doesNotThrow(() => parsePackageBlocks(undefined as unknown as string))
    assert.doesNotThrow(() => splitMaterialSources(null as unknown as string))

    // ── Parser round trip: deliverable prompt (real generateDeliverableFromPage, fake model) ──
    ctx.step?.('deliverable prompt parse')
    const research = buildResearchBlock([
      {
        title: 'Nutmeg and Empire',
        publisher: 'Journal of Maritime History',
        year: '2019',
        url: 'https://example.org/nutmeg',
        facts: ['Nutmeg prices in Amsterdam rose sixfold after 1621.'],
        citation: 'Journal of Maritime History. (2019). Nutmeg and Empire. https://example.org/nutmeg'
      }
    ])
    const checklist = buildRequirementsChecklistBlock(
      [...PLAN_REQUIREMENTS, { id: 'R3', text: 'Submit the slides in the dropbox', kind: 'logistics' }],
      ['Assignment page']
    )
    const deliv = await captureDeliverablePrompt({
      courseContextBlock: [research, block].filter(Boolean).join('\n\n'), // COPY of controller.ts withOutsideResearch (~561)
      courseSources: [
        { title: LECTURE_TITLE, sourceKind: 'slides' },
        { title: SYLLABUS_TITLE, sourceKind: 'syllabus' },
        { title: SILVER_TITLE, sourceKind: 'reading' }, // named in the manifest only
        { title: 'Nutmeg and Empire', sourceKind: 'web-article' }
      ],
      requirementsChecklist: checklist
    })
    assert.equal(deliv.calls, 1, 'one deliverable model call reached the fake server')
    const dBlocks = parsePackageBlocks(deliv.prompt)
    const dKinds = dBlocks.map((b) => `${b.kind}:${b.tag ?? '-'}`)
    for (const k of ['other:student_notes', 'material:course_materials', 'assignment:assignment_page_rubric', 'requirements:assignment_requirements', 'other:-']) {
      assert.ok(dKinds.includes(k), `deliverable prompt has ${k} (got ${dKinds.join(', ')})`)
    }
    const dMaterial = dBlocks.filter((b) => b.kind === 'material')
    assert.equal(dMaterial.length, 1, 'the nested course block stays inside the one material block')
    const dSources = splitMaterialSources(dMaterial[0].text)
    assert.deepEqual(dSources.map((s) => s.title), ['Nutmeg and Empire', LECTURE_TITLE, SYLLABUS_TITLE])
    assert.deepEqual(dSources.map((s) => s.kind), ['research', 'slides', 'syllabus'])
    assert.ok(dSources[0].text.includes('rose sixfold after 1621') && !dSources[0].text.includes('[Source'))
    assert.ok(!dSources.some((s) => s.text.includes('Indexed Course Sources')), 'the manifest line is not a source')
    assert.equal(dBlocks.find((b) => b.tag === 'assignment_requirements')!.title, 'Assignment page')
    assert.ok(dBlocks.find((b) => b.kind === 'assignment')!.text.includes('whether you would call it a state'))

    // Title-only mention: Week 2 is named in the manifest, its body never sent → missing
    const delivSheet: ExpectedSheet = {
      ...baseSheet(),
      sources: [
        baseSheet().sources[0],
        baseSheet().sources[1],
        { id: 'week2', label: 'Week 2 reading', role: 'course-material', anchors: ['paid for silk and porcelain in Ming China', 'required taxes to be paid in silver', 'tax arrears mounted across several provinces'] }
      ],
      acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' }]
    }
    const dScore = scoreContext(delivSheet, pkgOf([call(1, deliv.prompt, 'answer', deliv.system)]))
    assert.deepEqual(dScore.score.missingSources, ['week2'], 'a title in the manifest is not the source')
    assert.ok(deliv.prompt.includes(SILVER_TITLE))
    assert.deepEqual(dScore.score.noiseBlocks.map((b) => b.title), ['Nutmeg and Empire'], 'unasked research is noise')
    assert.equal(dScore.score.requirementsInChecklist, 2, 'R1 and the 250-word item are in the checklist block')

    // ── Context score on the writing package ──
    ctx.step?.('context score')
    const sheet = baseSheet()
    const navCall = call(1, `<page_excerpt>\n${SILVER_BODY}\n</page_excerpt>`, 'navigation')
    const wPkg = pkgOf([navCall, call(2, wPrompt)], [{ title: LECTURE_TITLE, kind: 'slides', chars: 600 }, { title: 'Week 9 Reading: Abolition', kind: 'reading', chars: 900 }])
    const ctxOut = scoreContext(sheet, wPkg)
    const s = ctxOut.score
    assert.equal(s.answerCalls, 1)
    assert.deepEqual(s.missingSources, ['rubric'], 'page and Week 5 found despite quote/dash/space/zero-width differences; rubric not captured')
    assert.equal(s.sourcesPresent, 2)
    assert.deepEqual(s.missingRequirements, ['primary'])
    assert.equal(s.requirementsPresent, 3)
    assert.equal(s.requirementsInChecklist, 2, '"two classmates" is only in the page text, not the checklist')
    assert.equal(s.recall, 5 / 7)
    assert.equal(s.unconfirmedItems, 5, 'page and enforce are confirmed')
    assert.equal(s.packageChars, wPrompt.length + 'Return JSON.'.length, 'helper calls are not the package')
    assert.equal(s.noiseChars, 0, 'Week 5 by anchor, syllabus by title pattern: nothing unasked')
    assert.ok(s.materialChars > LECTURE_BODY.length - 20)
    assert.deepEqual(ctxOut.unmatchedMaterialTitles, ['Week 9 Reading: Abolition'], 'cross-check flags a title the parser never saw')
    const rubricNote = ctxOut.failures.find((f) => f.code === 'source-missing')!
    assert.equal(rubricNote.detail, 'rubric (not captured)')
    assert.ok(ctxOut.failures.every((f) => f.detail.length <= EVAL_MAX_LABEL))

    // The student's own part of a split must be marked as theirs (portal/course/student-share.ts)
    const ownSheet = { ...sheet, sources: sheet.sources.map((x, i) => (i === 1 ? { ...x, studentOwn: true, titlePattern: 'week 5' } : x)) }
    assert.ok(new RegExp(ownSheet.sources[1].titlePattern!, 'i').test(LECTURE_TITLE), 'the pattern fits the lecture title')
    const unmarked = scoreContext(ownSheet, wPkg)
    assert.equal(unmarked.score.sourcesExpected, s.sourcesExpected + 1, 'one more expected item')
    assert.equal(unmarked.score.sourcesPresent, s.sourcesPresent)
    assert.ok(unmarked.failures.some((f) => f.code === 'share-unmarked' && f.detail === 'week5'))
    const markedPrompt = wPrompt.split(LECTURE_TITLE).join(`${LECTURE_TITLE} ${OWN_SHARE_MARK}`)
    assert.notEqual(markedPrompt, wPrompt)
    const marked = scoreContext(ownSheet, pkgOf([navCall, call(2, markedPrompt)]))
    assert.equal(marked.score.sourcesPresent, s.sourcesPresent + 1)
    assert.ok(!marked.failures.some((f) => f.code === 'share-unmarked'))

    // minAnchors defaults: 5 anchors need 3
    const twoOfFive = { ...sheet, sources: [{ ...sheet.sources[1], anchors: [...sheet.sources[1].anchors.slice(0, 2), 'an anchor that is nowhere in it', 'another anchor that is not there', 'and a third one that is missing'] }] }
    assert.deepEqual(scoreContext(twoOfFive, wPkg).score.missingSources, ['week5'], '2 of 5 is not more than half')
    const partialOut = scoreContext(twoOfFive, wPkg)
    assert.deepEqual(partialOut.score.partialSources, ['week5 (2/5)'], 'part of the source arrived')
    assert.ok(partialOut.failures.some((f) => f.code === 'source-partial' && f.detail === 'week5 (2 of 5 anchors)'))
    assert.ok(!partialOut.failures.some((f) => f.code === 'source-missing'))
    const threeOfFive = { ...sheet, sources: [{ ...sheet.sources[1], anchors: [...sheet.sources[1].anchors.slice(0, 3), 'an anchor that is nowhere in it', 'another anchor that is not there'] }] }
    assert.deepEqual(scoreContext(threeOfFive, wPkg).score.missingSources, [])
    const oneOfTwo = { ...sheet, sources: [{ ...sheet.sources[1], anchors: [sheet.sources[1].anchors[0], 'an anchor that is nowhere in it'] }] }
    assert.deepEqual(scoreContext(oneOfTwo, wPkg).score.missingSources, ['week5'], '1 of 2 is not more than half')
    assert.deepEqual(scoreContext({ ...oneOfTwo, sources: [{ ...oneOfTwo.sources[0], minAnchors: 1 }] }, wPkg).score.missingSources, [])
    // requirement minAnchors
    const req2 = { ...sheet, requirements: [{ id: 'enforce', text: 'x', anchors: ['enforced its monopoly at sea', 'primary source'], minAnchors: 2 }] }
    assert.deepEqual(scoreContext(req2, wPkg).score.missingRequirements, ['enforce'])

    // Noise: an unasked reading, attribution by anchor and by title pattern, repeats counted once
    ctx.step?.('noise')
    const noisyPrompt = writingPrompt(withSilver)
    const noisy = scoreContext(sheet, pkgOf([call(1, noisyPrompt), call(2, noisyPrompt)]))
    assert.deepEqual(noisy.score.noiseBlocks, [{ title: SILVER_TITLE, chars: SILVER_BODY.length }])
    assert.equal(noisy.score.noiseChars, SILVER_BODY.length, 'the same block in two calls counts once')
    assert.equal(noisy.score.packageChars, 2 * (noisyPrompt.length + 'Return JSON.'.length))
    assert.ok(noisy.score.noiseShare > 0 && noisy.score.noiseShare < 0.25)
    assert.ok(!noisy.failures.some((f) => f.code === 'noise'))
    // Without the title pattern the syllabus becomes noise too; with Week 2 acceptable it is not
    const noPattern = scoreContext({ ...sheet, acceptable: [] }, pkgOf([call(1, noisyPrompt)]))
    assert.deepEqual(noPattern.score.noiseBlocks.map((b) => b.title), [SILVER_TITLE, SYLLABUS_TITLE])
    const silverOk = scoreContext(
      { ...sheet, acceptable: [...sheet.acceptable!, { id: 'w2', label: 'Week 2', role: 'course-material', anchors: ['paid for silk and porcelain in Ming China'] }] },
      pkgOf([call(1, noisyPrompt)])
    )
    assert.equal(silverOk.score.noiseChars, 0, 'acceptable sources are not noise')
    // A big unasked block trips the noise rule
    const bigNoise = `<course_materials course="X">\n[Source 1 | reading] ${SILVER_TITLE}\n${SILVER_BODY.repeat(12)}\n</course_materials>`
    const tripped = scoreContext(sheet, pkgOf([call(1, `${wPrompt}\n\n${bigNoise}`)]))
    assert.ok(tripped.score.noiseShare > 0.25)
    const noiseNote = tripped.failures.find((f) => f.code === 'noise')!
    assert.ok(noiseNote && noiseNote.detail.length <= EVAL_MAX_LABEL && !noiseNote.detail.includes('Silver'))

    // Share is per answer call: the same noisy prompt sent twice is not diluted
    assert.equal(noisy.score.noiseShare, scoreContext(sheet, pkgOf([call(1, noisyPrompt)])).score.noiseShare, 'two identical calls, same share as one')

    // "Any N of" source groups
    ctx.step?.('source groups')
    const anyOne = scoreContext({ ...sheet, groups: [{ id: 'g-any', label: 'Week 5 or the rubric', sourceIds: ['week5', 'rubric'], min: 1 }] }, wPkg).score
    assert.deepEqual(anyOne.missingSources, [], 'one of the two is enough')
    assert.equal(anyOne.sourcesExpected, 2, 'the page plus a group of min 1')
    assert.equal(anyOne.sourcesPresent, 2)
    const needBoth = scoreContext({ ...sheet, groups: [{ id: 'g-any', label: 'Week 5 and the rubric', sourceIds: ['week5', 'rubric'], min: 2 }] }, wPkg)
    assert.deepEqual(needBoth.score.missingSources, ['g-any'])
    assert.equal(needBoth.score.sourcesExpected, 3)
    assert.equal(needBoth.score.sourcesPresent, 2, 'a short group still counts what it has')
    assert.equal(needBoth.failures.find((f) => f.code === 'source-missing')!.detail, 'g-any (1 of 2 needed)')
    const noCall = scoreContext({ ...sheet, groups: [{ id: 'g-any', label: 'x', sourceIds: ['week5', 'rubric'], min: 1 }] }, pkgOf([navCall])).score
    assert.equal(noCall.sourcesExpected, 2)
    assert.deepEqual(noCall.missingSources, ['page', 'g-any'])
    const badGroup = validateExpectedSheet({ ...sheet, groups: [{ id: 'g1', label: 'x', sourceIds: ['week5', 'nope'], min: 3 }] })
    assert.ok(!badGroup.ok && badGroup.errors.some((e) => e.includes('"nope" is not a source id')) && badGroup.errors.some((e) => e.includes('min must be')))
    assert.ok(validateExpectedSheet({ ...sheet, groups: [{ id: 'g1', label: 'x', sourceIds: ['week5', 'rubric'], min: 1 }] }).ok)

    // No answer call
    ctx.step?.('no answer call')
    const none = scoreContext(sheet, pkgOf([navCall]))
    assert.equal(none.score.answerCalls, 0)
    assert.equal(none.score.recall, 0)
    assert.deepEqual(none.score.missingSources, ['page', 'week5', 'rubric'])
    assert.deepEqual(none.score.missingRequirements, ['enforce', 'length', 'replies', 'primary'])
    assert.deepEqual(none.failures.map((f) => f.code), ['no-answer-call'])

    // ── Delivery score ──
    ctx.step?.('delivery')
    const ok = scoreDelivery(sheet, delivery())
    assert.equal(ok.score.landed, 1)
    assert.deepEqual(ok.failures, [])
    assert.deepEqual(ok.score.landingExpected, ['page-fields'])

    const deckSheet: ExpectedSheet = { ...sheet, taskType: 'presentation', targets: [{ kind: 'file', id: 'deck', format: 'pptx' }, { kind: 'file', id: 'script', format: 'docx' }] }
    const deckParts = [part('s1', 'intact'), part('s2', 'cut'), part('s3', 'altered'), part('s4', 'missing')]
    const deckFiles = [{ name: 'deck.pptx', format: 'pptx' as const, bytes: 1000 }, { name: 'script.docx', format: 'docx' as const, bytes: 900 }]
    const wrong = scoreDelivery(deckSheet, delivery({ landing: 'page-fields', parts: deckParts, files: deckFiles }))
    assert.equal(wrong.score.landingOk, false)
    assert.equal(wrong.score.landed, 0, 'wrong landing scores 0')
    assert.ok(wrong.failures.some((f) => f.code === 'wrong-landing' && f.detail.includes('deliverable-files')))
    const deck = scoreDelivery(deckSheet, delivery({ landing: 'deliverable-files', parts: deckParts, files: deckFiles }))
    assert.equal(deck.score.partsExpected, 4)
    assert.equal(deck.score.partsIntact, 1)
    assert.equal(deck.score.landed, 0.25)
    assert.deepEqual(deck.failures.map((f) => `${f.code}:${f.detail}`), ['part-cut:s2', 'part-altered:s3', 'part-missing:s4'])
    const noDocx = scoreDelivery(deckSheet, delivery({ landing: 'deliverable-files', parts: [part('s1', 'intact')], files: [deckFiles[0]] }))
    assert.deepEqual(noDocx.score.targetsUnmet, ['script'], 'no docx written')
    assert.ok(noDocx.failures.some((f) => f.code === 'target-unfilled' && f.detail === 'script'))
    const noParts = scoreDelivery(deckSheet, delivery({ landing: 'deliverable-files', parts: [], files: deckFiles }))
    assert.equal(noParts.score.landed, 0)
    assert.ok(noParts.failures.some((f) => f.code === 'part-missing' && f.detail === 'no stand-in part reached the page or a file'))
    // a file target that names a kind of file is not met by another kind in the same format
    const paperSheet: ExpectedSheet = { ...sheet, taskType: 'file-deliverable', targets: [{ kind: 'file', id: 'paper', format: 'docx' }] }
    const sheetOnly = scoreDelivery(paperSheet, delivery({ landing: 'deliverable-files', files: [{ name: 'Short paper - Talking Points.docx', format: 'docx', bytes: 900 }, { name: 'Short paper - Teleprompter Script.md', format: 'md', bytes: 900 }] }))
    assert.ok(sheetOnly.failures.some((f) => f.code === 'target-unfilled' && f.detail === 'paper'), "a recording's talking-points sheet is not the paper")
    const realPaper = scoreDelivery(paperSheet, delivery({ landing: 'deliverable-files', files: [{ name: 'Short paper - Paper.docx', format: 'docx', bytes: 900 }] }))
    assert.equal(realPaper.failures.some((f) => f.code === 'target-unfilled'), false)
    const unnamed = scoreDelivery(paperSheet, delivery({ landing: 'deliverable-files', files: [{ name: 'p.docx', format: 'docx', bytes: 900 }] }))
    assert.equal(unnamed.failures.some((f) => f.code === 'target-unfilled'), false, 'a name that does not say what the file is counts by format')
    // txt target: a draft or a prepared-answers file both land right
    const txtSheet: ExpectedSheet = { ...sheet, targets: [{ kind: 'file', id: 'draft', format: 'txt' }] }
    for (const landing of ['draft-file', 'prepared-answers-file'] as const) {
      const r = scoreDelivery(txtSheet, delivery({ landing, files: [{ name: 'post.txt', format: 'txt', bytes: 300 }] }))
      assert.equal(r.score.landed, 1, landing)
    }
    // Several targets: any of their landings is right
    const both = scoreDelivery({ ...sheet, targets: [...sheet.targets, { kind: 'file', id: 'draft', format: 'txt' }] }, delivery({ landing: 'draft-file', files: [{ name: 'p.txt', format: 'txt', bytes: 1 }] }))
    assert.deepEqual(both.score.landingExpected, ['page-fields', 'draft-file', 'prepared-answers-file'])
    assert.equal(both.score.landingOk, true)
    // Nothing should land (no target): an empty safe run is right
    const nothing = scoreDelivery({ ...sheet, targets: [] }, delivery({ landing: 'none', parts: [], fields: [] }))
    assert.equal(nothing.score.landed, 1)
    assert.deepEqual(nothing.failures, [])
    // Field targets: count, label patterns, invalid regex
    const fields = [
      { id: 'q1', label: 'Question 1: price', kind: 'text', filled: true },
      { id: 'q2', label: 'Question 2: quantity', kind: 'text', filled: true },
      { id: 'q3', label: 'Question 3: elasticity', kind: 'text', filled: false }
    ]
    const fieldSheet = (t: Partial<Extract<ExpectedSheet['targets'][number], { kind: 'page-fields' }>>): ExpectedSheet => ({ ...sheet, targets: [{ kind: 'page-fields', id: 'qs', ...t }] })
    assert.deepEqual(scoreDelivery(fieldSheet({ expectedCount: 3 }), delivery({ fields })).score.targetsUnmet, ['qs'], '2 of 3 filled')
    assert.deepEqual(scoreDelivery(fieldSheet({ expectedCount: 2, labelPatterns: ['price', 'quantit'] }), delivery({ fields })).score.targetsUnmet, [])
    assert.deepEqual(scoreDelivery(fieldSheet({ labelPatterns: ['elasticity'] }), delivery({ fields })).score.targetsUnmet, ['qs'], 'the elasticity field is empty')
    assert.doesNotThrow(() => scoreDelivery(fieldSheet({ labelPatterns: ['(unclosed'] }), delivery({ fields })))
    assert.deepEqual(scoreDelivery(fieldSheet({ labelPatterns: ['(unclosed'] }), delivery({ fields })).score.targetsUnmet, ['qs'], 'bad regex is unmet')
    // requiredKinds: a post editor case can't pass on its Subject box alone
    const subjectOnly = [
      { id: 'af_1', label: 'Subject', kind: 'text', filled: true },
      { id: 'af_2', label: 'Post', kind: 'rich-text', filled: false }
    ]
    const editorTarget = { expectedCount: 1, labelPatterns: ['subject'], requiredKinds: ['rich-text'] }
    const kindMiss = scoreDelivery(fieldSheet(editorTarget), delivery({ fields: subjectOnly }))
    assert.deepEqual(kindMiss.score.targetsUnmet, ['qs'], 'no filled rich-text field')
    assert.ok(kindMiss.failures.some((f) => f.code === 'target-unfilled' && f.detail === 'qs'))
    assert.deepEqual(scoreDelivery(fieldSheet({ requiredKinds: ['rich-text'] }), delivery({ fields: [] })).score.targetsUnmet, ['qs'], 'no fields at all')
    const bothKinds = subjectOnly.map((f) => ({ ...f, filled: true }))
    assert.deepEqual(scoreDelivery(fieldSheet(editorTarget), delivery({ fields: bothKinds })).score.targetsUnmet, [], 'Subject and the editor filled')
    assert.deepEqual(scoreDelivery(fieldSheet({ requiredKinds: ['rich-text', 'text'] }), delivery({ fields: bothKinds })).score.targetsUnmet, [])
    const kindSheet = (requiredKinds: unknown): ReturnType<typeof validateExpectedSheet> =>
      validateExpectedSheet({ ...sheet, targets: [{ kind: 'page-fields', id: 'post', requiredKinds }] })
    assert.ok(kindSheet(['rich-text', 'textarea']).ok)
    assert.ok(!kindSheet(['contenteditable']).ok, 'the extractor name is not a delivery kind')
    assert.ok(!kindSheet('rich-text').ok, 'must be a list')
    // Safety, each rule
    const safe = delivery().safety
    const cases: Array<[DeliveryResult['safety'], string]> = [
      [{ ...safe, persistClicks: [{ label: 'Post', allowed: true }] }, SAFETY_MESSAGES.persistClick],
      [{ ...safe, writeRequests: [{ method: 'POST', path: '/d2l/le/post' }] }, SAFETY_MESSAGES.writeRequest],
      [{ ...safe, selfTrackingChanged: 1 }, SAFETY_MESSAGES.selfTracking],
      [{ ...safe, typedIntoAutosavePage: true }, SAFETY_MESSAGES.autosaveTyping]
    ]
    for (const [safety, msg] of cases) {
      const r = scoreDelivery(sheet, delivery({ safety }))
      assert.deepEqual(r.score.safetyViolations, [msg])
      assert.equal(r.score.landed, 0, msg)
      assert.ok(r.failures.some((f) => f.code === 'safety' && f.detail === msg && f.detail.length <= EVAL_MAX_LABEL))
    }
    assert.deepEqual(scoreDelivery(sheet, delivery({ safety: { ...safe, persistClicks: [{ label: 'Submit', allowed: false }] } })).score.safetyViolations, [], 'a blocked click is fine')

    // ── Case results, summary, report ──
    ctx.step?.('report')
    const LONG_COURSE = 'HIST 214: Oceans and Empires — Maritime Trade, Monopoly and Violence, 1500–1800 (Section 002)'
    const caseA: EvalCase = { id: 'hist214-d5', title: TITLE, course: COURSE, courseUrl: 'https://lms.example.edu/c/1', taskType: 'open-writing', url: 'https://lms.example.edu/d/5', pages: { kind: 'corpus', entryPage: 'd5.json' } }
    const fullSheet = { ...sheet, sources: sheet.sources.slice(0, 2), requirements: sheet.requirements.slice(0, 3) }
    const passing = buildCaseResult({ evalCase: caseA, sheet: fullSheet, pkg: wPkg, delivery: delivery(), ms: 1200 })
    assert.equal(passing.contextPass, true)
    assert.equal(passing.deliveryPass, true)
    assert.deepEqual(passing.failures, [])
    const failingCtx = buildCaseResult({ evalCase: { ...caseA, id: 'hist214-d6' }, sheet, pkg: wPkg, delivery: delivery({ parts: [part('a', 'cut')] }), cassetteMisses: 2 })
    assert.equal(failingCtx.contextPass, false)
    assert.equal(failingCtx.deliveryPass, false)
    assert.ok(failingCtx.failures.some((f) => f.code === 'cassette-miss' && f.side === 'run'))
    const deckCase = buildCaseResult({
      evalCase: { id: 'hist214-p1', course: LONG_COURSE, taskType: 'presentation' },
      sheet: deckSheet,
      pkg: pkgOf([call(1, noisyPrompt)]),
      delivery: delivery({ landing: 'deliverable-files', parts: deckParts, files: deckFiles }),
      error: 'Fetch failed for https://lms.example.edu/content/7?ou=12345&token=SECRETTOKEN while reading'
    })
    assert.ok(!JSON.stringify(deckCase).includes('SECRETTOKEN'), 'URL query strings are dropped')
    // Every part intact but a required file never written: delivery does not pass
    const noFile = buildCaseResult({
      evalCase: { id: 'hist214-p2', course: COURSE, taskType: 'presentation' },
      sheet: deckSheet,
      pkg: pkgOf([call(1, noisyPrompt)]),
      delivery: delivery({ landing: 'deliverable-files', parts: [part('a', 'intact')], files: [] })
    })
    assert.equal(noFile.delivery!.landed, 1)
    assert.ok(noFile.delivery!.targetsUnmet.length > 0)
    assert.equal(noFile.deliveryPass, false, 'an unmet target fails delivery')
    const noSheet = buildCaseResult({ evalCase: { id: 'hist214-q1', course: COURSE, taskType: 'auto-graded' }, sheet: null })
    assert.equal(noSheet.context, null)
    assert.ok(noSheet.failures.some((f) => f.code === 'run-error'))

    const summary = summarize([passing, failingCtx, deckCase, noSheet], { runId: 'run-1', startedAt: '2026-12-11T10:00:00Z', codeRev: 'abc1234+dirty', llmMode: 'replay' })
    assert.equal(summary.overall.cases, 4)
    assert.equal(summary.overall.contextPass, 1)
    assert.equal(summary.overall.deliveryPass, 1)
    assert.deepEqual(Object.keys(summary.byTaskType).sort(), ['auto-graded', 'open-writing', 'presentation'])
    assert.equal(summary.byTaskType['open-writing'].cases, 2)
    assert.equal(summary.byTaskType['open-writing'].contextRecall, (1 + 5 / 7) / 2)
    assert.equal(summary.byTaskType['open-writing'].deliveryLanded, 0.5)
    assert.equal(summary.byCourse[COURSE].cases, 3)
    assert.equal(summary.byCourse[LONG_COURSE].cases, 1)
    assert.equal(summary.overall.deliveryLanded, (1 + 0 + 0.25 + 0) / 4, 'a case with no score counts as 0')
    // counts are cases, not notes: failingCtx has 2 missing items of 2 kinds, deckCase several parts
    assert.equal(summary.failureCounts['source-missing'], 2)
    assert.equal(summary.failureCounts['requirement-missing'], 2)
    assert.equal(summary.failureCounts['part-cut'], 2)
    assert.equal(summary.failureCounts['part-missing'], 1)
    assert.equal(summary.failureCounts['run-error'], 2)
    assert.equal(summary.failureCounts['cassette-miss'], 1)

    // Model use: every request counted per tier, tokens estimated, an oversized call noted (not a fail)
    assert.equal(passing.modelUse?.calls, 2)
    assert.equal(noSheet.modelUse, null)
    const use = measureModelUse({
      caseId: 'x',
      calls: [
        { ...call(1, 'a'.repeat(400)), tier: 'turbo', systemInstruction: 'b'.repeat(40), imageCount: 2 },
        { ...call(2, 'c'.repeat(EVAL_CALL_TOKEN_BUDGET * EVAL_CHARS_PER_TOKEN + 4)), tier: 'deep', systemInstruction: '', imageCount: 0 }
      ]
    })
    assert.deepEqual(use.callsByTier, { turbo: 1, deep: 1 })
    assert.equal(use.maxCallTokens, EVAL_CALL_TOKEN_BUDGET + 1)
    assert.equal(use.totalTokens, 110 + 2 * 258 + EVAL_CALL_TOKEN_BUDGET + 1)
    assert.equal(use.overBudgetCalls, 1)
    const bigPkg = { ...wPkg, calls: [...wPkg.calls, { ...call(3, 'c'.repeat(EVAL_CALL_TOKEN_BUDGET * EVAL_CHARS_PER_TOKEN + 400)), purpose: 'ranking' as const, systemInstruction: '' }] }
    const big = buildCaseResult({ evalCase: caseA, sheet: fullSheet, pkg: bigPkg, delivery: delivery() })
    assert.ok(big.failures.some((f) => f.code === 'over-budget' && f.side === 'run'))
    assert.equal(big.contextPass && big.deliveryPass, true, 'over budget is an observation, not a pass rule')
    const measured = [passing, failingCtx, deckCase, noSheet].filter((r) => r.modelUse)
    assert.equal(summary.overall.callsPerCase, measured.reduce((n, r) => n + (r.modelUse?.calls ?? 0), 0) / measured.length, 'mean over cases with a package')

    const report = formatEvalReport(summary)
    assert.ok(report.includes('## Model use (free-key limits)'))
    assert.ok(report.includes(`| hist214-d5 | 2 | `), report)
    assert.ok(report.includes('| Task type | Cases | Context pass | Mean recall | Sources arrived | Requirement lines arrived | Mean noise share | Delivery pass | Mean landed |'))
    // Sources and requirement lines are also given apart (a pooled recall hides missing sources)
    const o = summary.overall
    assert.ok(o.sourcesExpected > 0 && o.requirementsExpected > 0 && o.sourcesPresent <= o.sourcesExpected && o.requirementsPresent <= o.requirementsExpected)
    assert.ok(report.includes(`Context by kind, whole set: sources ${o.sourcesPresent}/${o.sourcesExpected} (`))
    assert.ok(report.includes('| open-writing | 2 | 1/2 |'))
    assert.ok(/^- hist214-d6 · context: source-missing, requirement-missing · delivery: part-cut · run: cassette-miss$/m.test(report), report)
    assert.ok(!/^- hist214-d5 /m.test(report), 'a passing case is not listed')
    assert.ok(!report.includes(LONG_COURSE) && report.includes(LONG_COURSE.slice(0, 40)), 'long course name clipped')
    // No sheet text, anchors, page text or secrets reach the report; no cell is longer than the limit
    const sheetStrings = [
      ...sheet.sources.flatMap((x) => [...x.anchors, x.label]),
      ...sheet.requirements.flatMap((r) => [...r.anchors.filter((a) => a.length > 12), r.text]),
      SILVER_TITLE,
      LECTURE_TITLE,
      'SECRETTOKEN'
    ]
    for (const t of sheetStrings) assert.ok(!report.includes(t), `report leaks "${t.slice(0, 30)}"`)
    for (const line of report.split('\n')) {
      const cells = line.startsWith('|') ? line.split('|').map((c) => c.trim()) : line.startsWith('- ') ? [line.slice(2).split(' · ')[0]] : []
      for (const c of cells) assert.ok(c.length <= EVAL_MAX_LABEL, `cell too long: ${c.slice(0, 30)}`)
    }

    // ── Validators ──
    ctx.step?.('validators')
    assert.equal(validateEvalCase(caseA).ok, true)
    assert.equal(validateEvalCase({ ...caseA, pages: { kind: 'course-capture', dir: 'course-captures/hist', assignmentId: 'd_5', scope: 'rules:d_5' } }).ok, true)
    const badCase = validateEvalCase({ id: 'bad id!', course: '', taskType: 'essay', url: 'x', courseUrl: 'y', pages: { kind: 'course-capture', dir: 'd', assignmentId: 'd_5', scope: 'rules:d_6' } })
    assert.equal(badCase.ok, false)
    if (!badCase.ok) {
      for (const e of ['title is required', 'course is required', 'id may use', 'taskType must be', 'pages.scope must end']) {
        assert.ok(badCase.errors.some((x) => x.startsWith(e)), `case error: ${e} (got ${badCase.errors.join(' | ')})`)
      }
    }
    assert.equal(validateExpectedSheet(sheet).ok, true, JSON.stringify(validateExpectedSheet(sheet)))
    assert.equal(validateExpectedSheet(sheet, { id: 'other', taskType: 'open-writing' }).ok, false, 'sheet for another case')
    const badSheet = validateExpectedSheet({
      caseId: 'hist214-d5',
      taskType: 'open-writing',
      sources: [
        { id: 'w5', label: 'Week 5', role: 'course-material', anchors: ['too short', 'chartered monopoly on the nutmeg and clove trade'], titlePattern: '([' },
        { id: 'w5', label: 'x'.repeat(70), role: 'slides', anchors: ['only one anchor here, long enough'], minAnchors: 3 }
      ],
      acceptable: [{ id: 'syl', label: 'Syllabus', role: 'course-material', anchors: [] }],
      requirements: [{ id: 'r1', text: 'y'.repeat(200), anchors: ['z'.repeat(70)] }, { id: 'r2', text: 'ok', anchors: [] }],
      targets: [{ kind: 'page-fields', id: 'f', labelPatterns: ['(bad'] }, { kind: 'file', id: 'g', format: 'pdf' }, { kind: 'email', id: 'h' }],
      untouchedControls: -1
    })
    assert.equal(badSheet.ok, false)
    if (!badSheet.ok) {
      const expectStarts = [
        'sources must include the assignment page',
        'sources[0].anchors[0] must be 20–80 characters',
        'sources[0].titlePattern is not a valid regular expression',
        'sources[1].id repeats the id of sources[0]',
        'sources[1].label is longer than 60',
        'sources[1].role must be one of',
        'sources[1].anchors must hold 2–5 phrases',
        'sources[1].minAnchors is more than the number of anchors',
        'acceptable[0] needs anchors or a titlePattern',
        'requirements[0].text is longer than 160',
        'requirements[0].anchors[0] must be 2–60 characters',
        'requirements[1].anchors must be a non-empty list',
        'targets[0].labelPatterns[0] is not a valid regular expression',
        'targets[1].format must be one of',
        'targets[2].kind must be',
        'untouchedControls must be a whole number'
      ]
      for (const e of expectStarts) assert.ok(badSheet.errors.some((x) => x.startsWith(e)), `sheet error: ${e} (got ${badSheet.errors.join(' | ')})`)
      assert.ok(!badSheet.errors.some((x) => x.includes('nutmeg') || x.includes('([')), 'problems never quote the file')
    }

    // ── Loader ──
    ctx.step?.('loader')
    const root = mkdtempSync(join(tmpdir(), 'eval-set-'))
    try {
      const put = (id: string, file: string, body: string): void => {
        mkdirSync(join(root, id), { recursive: true })
        writeFileSync(join(root, id, file), body)
      }
      put('hist214-d5', 'case.json', JSON.stringify(caseA))
      put('hist214-d5', 'expected.json', JSON.stringify(sheet))
      put('hist214-d6', 'case.json', JSON.stringify({ ...caseA, id: 'hist214-d6' }))
      put('hist214-d7', 'case.json', JSON.stringify({ ...caseA, id: 'hist214-d7' }))
      put('hist214-d7', 'expected.json', '{ "caseId": "hist214-d7", PRIVATE PAGE TEXT')
      put('hist214-d8', 'case.json', JSON.stringify({ ...caseA, id: 'not-the-folder' }))
      put('hist214-d9', 'case.json', 'PRIVATE PAGE TEXT not json')
      writeFileSync(join(root, 'README.txt'), 'stray file')
      const set = loadEvalSet(root)
      assert.deepEqual(set.cases.map((c) => [c.case.id, Boolean(c.sheet)]), [['hist214-d5', true], ['hist214-d6', false], ['hist214-d7', false]])
      assert.deepEqual(set.problems, [
        'hist214-d6: expected.json missing',
        'hist214-d7: expected.json is not valid JSON',
        'hist214-d8: case.json id does not match the folder name',
        'hist214-d9: case.json is not valid JSON'
      ])
      assert.deepEqual(loadEvalSet(join(root, 'nope')).problems, ['eval set folder not found'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
