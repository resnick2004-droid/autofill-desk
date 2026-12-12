/**
 * Eval model tap (docs/quality/process.md §0, eval/llm-tap.ts + eval/stand-in.ts): every model
 * request is classified by purpose and answered offline — `answer` calls by the fixed stand-in,
 * helper calls by the cassette or a neutral stand-in. The stand-in must parse in the real callers and
 * every marker must reach their parsed result or the written files. Zero network: a fetch spy fails
 * the suite if anything reaches `globalThis.fetch` while the interceptor is installed.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { solveDomSnapshot } from '../../electron/services/autofill/dom-solver'
import { itemPageHtml } from '../../electron/services/autofill/eval/case-pages'
import { fileLanding, keptParts, locateValue, tickedInFile } from '../../electron/services/autofill/eval/delivery-observe'
import { classifyLlmCall, createEvalTap, DEFAULT_RECORD_PURPOSES, requestHash } from '../../electron/services/autofill/eval/llm-tap'
import { installFetchGuard } from '../../electron/services/autofill/eval/network-guard'
import type { LlmCassette } from '../../electron/services/autofill/eval/types'
import { setLlmInterceptor, type LlmJsonRequest } from '../../electron/services/autofill/llm-router'
import { TASK_STEP_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal-autopilot'
import { NAVIGATOR_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal/fallback/ai-course-navigator'
import {
  generateDeliverableFromPage,
  readDeliverableIntegrityReport,
  type DeliverableDetectionResult
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { extractTextFromBuffer } from '../../electron/services/autofill/portal/documents/document-extractor'
import { JUDGE_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal/fallback/grounding-judge'
import { normalizeForIntegrity } from '../../electron/services/autofill/portal/deliver/output-integrity'
import { SYSTEM_INSTRUCTION as SCANNED_SYSTEM } from '../../electron/services/autofill/portal/documents/scanned-document-reader'
import { JUDGE_SYSTEM, prepareSpecPlan, type SpecSourceCandidate } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import type { TestSuite } from './suites'

const KEY = 'AIzaEVAL-placeholder-key-not-real'
const TITLE = 'Unit 4 Problem Set: Market Equilibrium'

const PAGE_TEXT =
  `${TITLE}\nAnswer every question below. ` +
  'Q1. In one sentence, explain what happens to price when demand rises and supply stays fixed. [[INPUT id="af_1" type="text"]] ' +
  'Q2. A market has demand Q = 100 - 2P and supply Q = 3P. What is the equilibrium price? [[INPUT id="af_2" type="number"]] ' +
  'Q3. Which curve shifts when consumer income rises for a normal good? [[FIELD id="af_3"]] ' +
  'Q4. Pick the best description of a price ceiling. [[FIELD id="af_4"]] '

const FORM_SNAPSHOT = {
  target: { windowId: 1, tabId: 1 },
  url: 'https://lms.example.edu/course/econ/homework/4',
  title: TITLE,
  documentText: PAGE_TEXT,
  fields: [
    { id: 'af_1', kind: 'text', label: 'Q1 explain the price change', signals: { inputType: 'text' } },
    { id: 'af_2', kind: 'text', label: 'Q2 equilibrium price', signals: { inputType: 'number' } },
    {
      id: 'af_3',
      kind: 'radio-group',
      label: 'Q3 which curve shifts',
      options: [
        { id: 'af_3_0', label: 'The demand curve' },
        { id: 'af_3_1', label: 'The supply curve' }
      ]
    },
    {
      id: 'af_4',
      kind: 'select',
      label: 'Q4 price ceiling',
      options: [
        { id: 'A legal maximum price', label: 'A legal maximum price' },
        { id: 'A legal minimum price', label: 'A legal minimum price' }
      ]
    }
  ],
  figures: [],
  totalControlsOnPage: 4,
  alreadyAnsweredCount: 0
} as unknown as DomPageSnapshot

const DECK_PAGE =
  'Final Presentation and Paper: Trade Policy. Prepare a slide presentation and a short paper on tariffs and trade policy. ' +
  'Use the rubric to guide your work. Grading criteria: accuracy (40 points), evidence (30 points), clarity (30 points). '.repeat(2)

const SPEC_DOC =
  'Final Presentation and Paper Instructions. Your presentation must explain how tariffs change domestic prices, ' +
  'compare tariffs with quotas, and recommend a policy for a small open economy. Write a paper of 1500 words. ' +
  'Cite at least two course readings. Grading criteria: accuracy (40 points), evidence (30 points), clarity (30 points).'

const SNIPPETS: SpecSourceCandidate[] = [
  { title: 'Final Presentation and Paper Instructions', sourceKind: 'rubric', excerpt: SPEC_DOC }
]

const SOURCES = [
  { title: 'Chapter Nine International Trade Policy Reading', sourceKind: 'reading' },
  { title: 'Lecture Seven Tariffs and Quotas Slides', sourceKind: 'lecture' }
]

const req = (systemInstruction: string, promptText = 'p', extra: Partial<LlmJsonRequest> = {}): LlmJsonRequest => ({
  apiKey: KEY,
  tier: 'turbo',
  systemInstruction,
  promptText,
  signal: AbortSignal.timeout(5_000),
  ...extra
})

export const suite: TestSuite = {
  name: 'Eval model tap (classification, stand-in reaches fields and files, cassette, zero network)',
  run: async (ctx) => {
    const realFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls++
      throw new Error('network is not allowed while the eval interceptor is installed')
    }) as typeof fetch
    const baseDir = mkdtempSync(join(tmpdir(), 'eval-tap-out-'))
    const cacheDir = mkdtempSync(join(tmpdir(), 'eval-tap-cache-'))
    try {
      // 1. Classification by system instruction (helpers that need no real call site)
      ctx.step?.('classify helper purposes')
      assert.equal(classifyLlmCall(req(TASK_STEP_SYSTEM_INSTRUCTION)), 'navigation')
      assert.equal(classifyLlmCall(req(NAVIGATOR_SYSTEM_INSTRUCTION)), 'navigation')
      assert.equal(classifyLlmCall(req(JUDGE_SYSTEM_INSTRUCTION)), 'ranking')
      assert.equal(classifyLlmCall(req('You choose which course materials a student needs for one assignment.\nmore')), 'ranking')
      assert.equal(classifyLlmCall(req(JUDGE_SYSTEM)), 'coverage-judge')
      assert.equal(classifyLlmCall(req(SCANNED_SYSTEM)), 'material-reader')
      assert.equal(classifyLlmCall(req('anything', 'p', { webSearch: true })), 'research')
      assert.equal(classifyLlmCall(req("You plan searches for a university student's assignment that asks for outside sources.")), 'research')
      assert.equal(classifyLlmCall(req('You are a voice-fidelity copy editor. Your ONLY job')), 'voice-polish')
      assert.equal(classifyLlmCall(req('You are a helpful assistant. Do exactly what the user asks.')), 'other')
      assert.deepEqual(DEFAULT_RECORD_PURPOSES, ['requirements', 'stated-format'])

      // 2. Real call sites through the tap (replay mode, empty cassette)
      const tap = createEvalTap({ caseId: 'unit', cassette: null, mode: 'replay' })
      setLlmInterceptor(tap.intercept)

      ctx.step?.('solveDomSnapshot through the tap')
      const answers = await solveDomSnapshot({
        apiKey: KEY,
        model: 'gemini-3.5-flash',
        context: '',
        answerStyle: 'match-page',
        snapshot: FORM_SNAPSHOT,
        signal: AbortSignal.timeout(10_000)
      })
      const solverCall = tap.calls().find((c) => c.purpose === 'answer')
      assert.ok(solverCall, 'the solver call is classified as answer')
      assert.equal(solverCall.answeredBy, 'stand-in')
      const solverParts = tap.partDetails().filter((p) => p.id.startsWith(`c${solverCall.seq}:`))
      assert.deepEqual(solverParts.map((p) => p.fieldId), ['af_1', 'af_2', 'af_3', 'af_4'], 'one stand-in part per target field')
      for (const part of solverParts) {
        const a = answers.find((x) => x.id === part.fieldId)
        assert.ok(a, `the solver kept an answer for ${part.fieldId}`)
        assert.ok(String(a.value ?? '').includes(part.marker), `marker of ${part.fieldId} (${part.role}) reached the parsed answer`)
      }
      assert.equal(solverParts.find((p) => p.fieldId === 'af_2')?.role, 'number', 'numeric input gets a number')
      assert.equal(solverParts.find((p) => p.fieldId === 'af_3')?.optionLabel, 'The demand curve')

      ctx.step?.('prepareSpecPlan through the tap')
      const plan = await prepareSpecPlan({
        apiKey: KEY,
        assignmentTitle: 'Final Presentation and Paper: Trade Policy',
        pageText: DECK_PAGE,
        snippets: SNIPPETS,
        cacheDir,
        signal: AbortSignal.timeout(10_000)
      })
      const reqCall = tap.calls().find((c) => c.purpose === 'requirements')
      assert.ok(reqCall, 'requirement extraction is classified as requirements')
      assert.equal(reqCall.answeredBy, 'stand-in')
      assert.equal(tap.misses(), 1, 'a recordable purpose with no cassette entry is a miss in replay')
      assert.equal(plan?.requirements.length ?? 0, 0, 'neutral requirement list is empty')

      ctx.step?.('generateDeliverableFromPage through the tap')
      const detection: DeliverableDetectionResult = {
        isDeliverablePage: true,
        kind: 'mixed',
        hasFileUpload: true,
        hasOnlyCommentInputs: true,
        requiresRecording: false,
        isProctoredExam: false,
        requiresProctoring: false,
        reason: 'test'
      }
      const built = await generateDeliverableFromPage({
        apiKey: KEY,
        course: 'ECON 210',
        assignmentTitle: 'Final Presentation and Paper: Trade Policy',
        detection,
        snapshot: { ...FORM_SNAPSHOT, documentText: DECK_PAGE, fields: [], title: 'Final Presentation and Paper' } as DomPageSnapshot,
        courseContextBlock: `<course_materials>\n${SPEC_DOC}\n</course_materials>`,
        courseSources: SOURCES,
        signal: AbortSignal.timeout(20_000),
        baseDir
      })
      const deliverableCalls = tap.calls().filter((c) => c.purpose === 'answer' && c.seq !== solverCall.seq)
      assert.ok(deliverableCalls.length >= 1, 'deliverable stages are classified as answer')
      const filesText = built.files
        .map((f) => normalizeForIntegrity(extractTextFromBuffer(readFileSync(f.path), f.path)))
        .join('\n')
      const deliverableParts = tap.partDetails().filter((p) => deliverableCalls.some((c) => p.id.startsWith(`c${c.seq}:`)))
      assert.ok(deliverableParts.length > 20, 'deck and paper parts were handed out')
      const missingMarkers = deliverableParts.filter((p) => !filesText.includes(normalizeForIntegrity(p.marker)))
      assert.deepEqual(missingMarkers.map((p) => p.id), [], 'every deliverable marker reached a file')
      const integrity = readDeliverableIntegrityReport(built.folderPath)
      assert.ok(integrity && integrity.checked > 0, 'integrity report written')
      const dropped = integrity.findings.filter((f) => f.bucket === 'D')
      assert.deepEqual(dropped.map((f) => `${f.problem} ${f.where}`), [], 'auditDeliverableFiles reports no dropped or cut unit')
      assert.ok(tap.standIns().length >= 2 && tap.standIns().every((s) => s.parts.every((p) => !('optionLabel' in p))), 'contract parts carry no runner detail')

      // 3. Cassette: a hit answers from it; replay of a missing listed purpose is a miss; a non-listed
      //    purpose gets the neutral stand-in and is NOT a miss
      ctx.step?.('cassette hit and miss')
      const extraction = reqCall
      const cassette: LlmCassette = {
        version: 1,
        entries: {
          [extraction.requestHash]: {
            purpose: 'requirements',
            responseText: JSON.stringify({ requirements: [{ id: 'a', text: 'Compare tariffs with quotas', kind: 'content' }] }),
            recordedAt: '2026-12-11T00:00:00.000Z'
          }
        }
      }
      const replay = createEvalTap({ caseId: 'unit', cassette, mode: 'replay' })
      setLlmInterceptor(replay.intercept)
      rmSync(join(cacheDir, 'spec-requirements-cache.json'), { force: true })
      const fromCassette = await prepareSpecPlan({
        apiKey: KEY,
        assignmentTitle: 'Final Presentation and Paper: Trade Policy',
        pageText: DECK_PAGE,
        snippets: SNIPPETS,
        cacheDir,
        signal: AbortSignal.timeout(10_000)
      })
      assert.equal(replay.calls()[0]?.answeredBy, 'cassette')
      assert.equal(fromCassette?.requirements.length, 1, 'cassette answer reached the caller')
      assert.equal(replay.misses(), 0)
      await replay.intercept(req(TASK_STEP_SYSTEM_INSTRUCTION))
      assert.equal(replay.misses(), 0, 'navigation is not listed: neutral stand-in, not a miss')
      const unseen = await replay.intercept(req(extraction.systemInstruction, 'Assignment: another\n\n<instructions>\nx\n</instructions>'))
      assert.deepEqual(JSON.parse(unseen?.text || '{}'), { requirements: [] })
      assert.equal(replay.misses(), 1, 'listed purpose without an entry is a miss')
      const listedNav = createEvalTap({ caseId: 'unit', cassette: null, mode: 'replay', recordPurposes: ['navigation'] })
      await listedNav.intercept(req(TASK_STEP_SYSTEM_INSTRUCTION))
      await listedNav.intercept(req(extraction.systemInstruction))
      assert.equal(listedNav.misses(), 1, 'only the listed purpose counts as a miss')

      // 4. Record mode: a listed purpose goes to `live` once and is stored; answers never do
      ctx.step?.('record mode')
      let liveCalls = 0
      const recorder = createEvalTap({
        caseId: 'unit',
        cassette: null,
        mode: 'record',
        live: async (r) => {
          liveCalls++
          assert.equal(classifyLlmCall(r), 'requirements', 'only listed purposes reach the live model')
          return { text: '{"requirements":[]}', provider: 'gemini', model: 'live-model', usedBackup: false }
        }
      })
      const recReq = req(extraction.systemInstruction, extraction.promptText)
      await recorder.intercept(recReq)
      await recorder.intercept(req(FORM_SNAPSHOT.title))
      await recorder.intercept(req(TASK_STEP_SYSTEM_INSTRUCTION))
      assert.equal(liveCalls, 1)
      assert.equal(recorder.calls()[0].answeredBy, 'live')
      assert.equal(recorder.cassette().entries[requestHash(recReq)]?.responseText, '{"requirements":[]}', 'live answer stored')
      assert.equal(recorder.misses(), 0)

      ctx.step?.('zero network')
      assert.equal(fetchCalls, 0, 'nothing reached globalThis.fetch with the interceptor installed')

      // 5. Runner pieces: where a part landed, which parts were kept, saved pages stay inert
      ctx.step?.('delivery observation helpers')
      const value = 'EVM001002K is the eval stand in answer for this field written as one plain sentence'
      const norm = (s: string): string => normalizeForIntegrity(s)
      assert.equal(locateValue(value, 'EVM001002K', norm(`x ${value} y`)), 'intact')
      // A checkbox in a prepared-answers file: its label, then the tick line; a symbol label is compared as written
      assert.equal(tickedInFile('Sample mean', '1. Sample mean\n   Answer: Tick this box\n'), true)
      assert.equal(tickedInFile('𝜇', '4. 𝜇\n   Answer: Tick this box\n\n5. 𝜎\n   Answer: 12\n'), true)
      assert.equal(tickedInFile('𝜎', '4. 𝜇\n   Answer: Tick this box\n\n5. 𝜎\n   Answer: 12\n'), false)
      assert.equal(tickedInFile('', '1. \n   Answer: Tick this box\n'), false)
      assert.equal(locateValue(value, 'EVM001002K', norm('EVM001002K is the eval stand in answer for this')), 'cut')
      assert.equal(locateValue(value, 'EVM001002K', norm('EVM001002K something else entirely')), 'altered')
      assert.equal(locateValue(value, 'EVM001002K', norm('nothing here')), null)
      const kept = keptParts([
        { id: 'c2:af_1', role: 'field', marker: 'A', value: 'A' },
        { id: 'c2:af_2', role: 'field', marker: 'B', value: 'B' },
        { id: 'c5:af_1', role: 'field', marker: 'C', value: 'C' }
      ])
      assert.deepEqual(kept.map((p) => p.marker), ['B', 'C'], 'a later answer to the same field replaces the earlier one')
      assert.equal(fileLanding([{ name: 'x/Title - Prepared answers.txt', format: 'txt' }]), 'prepared-answers-file')
      assert.equal(fileLanding([{ name: 'x/Title - Draft discussion post.txt', format: 'txt' }, { name: 'x/.scorecard.json', format: 'json' }]), 'draft-file')
      assert.equal(fileLanding([{ name: 'x/Deck - Slides.pptx', format: 'pptx' }, { name: 'x/Deck - Speaker Script.md', format: 'md' }]), 'deliverable-files')
      assert.equal(fileLanding([{ name: 'x/.blueprint.json', format: 'json' }]), null)
      const inert = itemPageHtml('<html><head></head><body onload="x()"><script>var autosave = new AutoSave()</script><script src="a.js" type="module"></script><button onclick="post()">Post</button></body></html>', 'https://lms.example.edu/final')
      assert.ok(inert.includes('<script type="text/x-af-inert">var autosave = new AutoSave()</script>'), 'inline script kept as inert text')
      assert.ok(inert.includes('<script type="text/x-af-inert" src="a.js">'), 'external script never loads')
      assert.ok(!/onload=|onclick=/.test(inert), 'inline handlers dropped')
      assert.ok(inert.includes('<base href="https://lms.example.edu/final">'), 'base for an aliased address')
      let blocked = 0
      const unguard = installFetchGuard({ allowHosts: [], onBlocked: () => blocked++ })
      await assert.rejects(() => fetch('https://example.org/figure.png'))
      unguard()
      assert.equal(blocked, 1, 'a direct fetch is refused and counted')
    } finally {
      setLlmInterceptor(null)
      globalThis.fetch = realFetch
      rmSync(baseDir, { recursive: true, force: true })
      rmSync(cacheDir, { recursive: true, force: true })
    }
  }
}
