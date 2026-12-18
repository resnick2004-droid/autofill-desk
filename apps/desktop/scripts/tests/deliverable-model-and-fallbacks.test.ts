/**
 * Deliverable engine: the student's model choice, course-material caps, and soft-failure warnings.
 *   1. The selected model (Turbo = gemini-3.5-flash-lite) is the FIRST model requested for both
 *      generation and Refine; gemini-3.5-flash never jumps ahead of it.
 *   2. The "Indexed Course Sources:" manifest lists every grounded source (no 12-name cap).
 *   3. The course material saved for Refine keeps text past 64,000 chars, up to
 *      COURSE_PACKAGE_CHAR_BUDGET, on the normal path and the mock-solver path, and Refine sends it.
 *   4. A failing designed `.pptx` build or polish pass is reported as a warning while the fallback
 *      deliverable is still returned.
 *
 * Offline: a local fake Gemini endpoint, eval mode on (no outline or polish calls), no key spend.
 * Standalone script: run by scripts/tests/run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { COURSE_PACKAGE_CHAR_BUDGET } from '../../electron/services/autofill/portal/course/course-source'
import {
  deliverableModelCascade,
  generateDeliverableFromPage,
  keepOnPolishFailure,
  loadStoredBlueprint,
  maybeAttachPdfDeliverable,
  refineDeliverableFromFeedback,
  writeDeliverableFiles,
  type DeliverableBlueprint,
  type DeliverableDetectionResult
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'

process.env.AUTOFILL_EVAL = '1'

const COURSE = 'ECON 210: Markets and Policy'
const LITE = 'gemini-3.5-flash-lite'
const notes = (i: number): string =>
  `In this part I explain point ${i}, linking it back to the lecture so the audience sees how the market responds when the price rises and buyers shift to substitutes.`
const DECK = {
  title: 'Price Ceilings in Practice',
  subtitle: COURSE,
  slides: [1, 2, 3, 4, 5, 6].map((i) => ({ heading: `Point ${i}`, bullets: [`Bullet ${i}a`, `Bullet ${i}b`], speakerNotes: notes(i), layout: 'bullets' })),
  sections: [],
  citations: [],
  humanStepsRemaining: ['Review the slides.']
}
const LATE_MARKER = 'LATE-MATERIAL-MARKER-PAST-64K'
// 100k chars of course material, with a marker well past the old 64,000 cap
const BIG_BLOCK = `${'Lecture text about elasticity and welfare. '.repeat(2_100).slice(0, 90_000)}${LATE_MARKER}${' Tail of the reading.'.repeat(600)}`.slice(0, 100_000)
const SOURCES = Array.from({ length: 20 }, (_, i) => ({ title: `Reading ${String(i + 1).padStart(2, '0')} Unique Title`, sourceKind: 'reading' }))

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
  url: 'https://lms.example.edu/d/9',
  title: 'Presentation: Price Ceilings',
  documentText: 'Presentation: Price Ceilings\nBuild a 6-slide deck with speaker notes on a price ceiling from the course readings.',
  fields: [],
  figures: [],
  totalControlsOnPage: 0,
  alreadyAnsweredCount: 0
} as unknown as DomPageSnapshot

interface SeenRequest {
  model: string
  body: string
}

async function withFakeGemini<T>(fn: (endpoint: string, seen: SeenRequest[]) => Promise<T>): Promise<T> {
  const seen: SeenRequest[] = []
  const srv = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      seen.push({ model: /models\/([^:/?]+)/.exec(req.url || '')?.[1] || '', body: raw })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(DECK) }] }, finishReason: 'STOP' }] }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  try {
    return await fn(`http://127.0.0.1:${(srv.address() as { port: number }).port}`, seen)
  } finally {
    srv.close()
  }
}

async function main(): Promise<void> {
  const tempDir = mkdtempSync(join(tmpdir(), 'autofill-deliv-model-'))
  let checks = 0
  try {
    // ── 1. Model order ──
    assert.deepEqual(deliverableModelCascade(LITE), [LITE, 'gemini-3.5-flash'], 'Turbo: the lite model is tried first')
    assert.deepEqual(deliverableModelCascade(undefined), ['gemini-3.5-flash', LITE], 'no choice: the defaults')
    assert.deepEqual(deliverableModelCascade('gemini-3.5-flash'), ['gemini-3.5-flash', LITE], 'duplicates removed')
    checks++

    const built = await withFakeGemini(async (endpoint, seen) => {
      const summary = await generateDeliverableFromPage({
        apiKey: 'AIzaFAKE-deliverable-model-key',
        model: LITE,
        course: COURSE,
        assignmentTitle: 'Presentation: Price Ceilings',
        detection,
        snapshot,
        courseContextBlock: BIG_BLOCK,
        courseSources: SOURCES,
        signal: AbortSignal.timeout(30_000),
        baseDir: tempDir,
        endpointOverride: { gemini: endpoint }
      })
      return { summary, seen: [...seen] }
    })
    assert.ok(built.seen.length > 0, 'generation reached the fake endpoint')
    assert.equal(built.seen[0].model, LITE, `generation: first request uses the selected model (got ${built.seen[0].model})`)
    checks++

    // ── 2. Manifest keeps every source name ──
    const prompt = built.seen[0].body
    const manifestLine = /Indexed Course Sources:[^\\]*/.exec(prompt)?.[0] || ''
    for (const s of SOURCES) assert.ok(manifestLine.includes(s.title), `manifest lists "${s.title}"`)
    checks++

    // ── 3. Saved grounding keeps material past 64,000 chars (normal path) ──
    const stored = loadStoredBlueprint(built.summary.folderPath)
    const savedBlock = stored?.groundingSnapshot?.courseContextBlock || ''
    assert.ok(BIG_BLOCK.length > 64_000 && BIG_BLOCK.length <= COURSE_PACKAGE_CHAR_BUDGET)
    assert.equal(savedBlock.length, BIG_BLOCK.trim().length, 'saved course material is not cut at 64,000 chars')
    assert.ok(savedBlock.includes(LATE_MARKER), 'material past 64,000 chars is saved for Refine')
    checks++

    // ── 1 + 3. Refine: selected model first, and it sends the saved material past 64,000 chars ──
    const refined = await withFakeGemini(async (endpoint, seen) => {
      await refineDeliverableFromFeedback({
        apiKey: 'AIzaFAKE-deliverable-model-key',
        model: LITE,
        folderPath: built.summary.folderPath,
        course: COURSE,
        assignmentTitle: 'Presentation: Price Ceilings',
        refinementPrompt: 'Use a clearer example on slide 2.',
        signal: AbortSignal.timeout(30_000),
        endpointOverride: { gemini: endpoint }
      }).catch(() => null) // only the request matters here
      return [...seen]
    })
    assert.ok(refined.length > 0, 'Refine reached the fake endpoint')
    assert.equal(refined[0].model, LITE, `Refine: first request uses the selected model (got ${refined[0].model})`)
    assert.ok(refined[0].body.includes(LATE_MARKER), 'Refine receives course material past 64,000 chars')
    checks++

    // ── 3. Mock-solver path saves the same budget ──
    process.env.MOCK_SOLVER = '1'
    try {
      const mockSummary = await generateDeliverableFromPage({
        apiKey: 'AIzaFAKE-deliverable-model-key',
        model: LITE,
        course: COURSE,
        assignmentTitle: 'Presentation: Price Ceilings (mock)',
        detection,
        snapshot,
        courseContextBlock: BIG_BLOCK,
        courseSources: SOURCES,
        signal: AbortSignal.timeout(30_000),
        baseDir: join(tempDir, 'mock')
      })
      const mockSaved = loadStoredBlueprint(mockSummary.folderPath)?.groundingSnapshot?.courseContextBlock || ''
      assert.ok(mockSaved.includes(LATE_MARKER), 'mock path: material past 64,000 chars is saved')
    } finally {
      delete process.env.MOCK_SOLVER
    }
    checks++

    // ── 4. A failing designed .pptx build warns and keeps the plain .pptx ──
    const bp: DeliverableBlueprint = { ...DECK, kind: 'presentation', title: 'Soft Failure Deck' } as DeliverableBlueprint
    const sync = writeDeliverableFiles(bp, COURSE, join(tempDir, 'softfail'))
    const pptx = sync.files.find((f) => f.kind === 'pptx')
    assert.ok(pptx, 'plain .pptx written first')
    const before = readFileSync(pptx.path)
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
    if (!isRoot) {
      chmodSync(pptx.path, 0o444) // the designed deck cannot replace it
      const logs: Array<{ level: string; message: string }> = []
      const origWarn = console.warn
      const consoleWarns: string[] = []
      console.warn = (...args: unknown[]) => void consoleWarns.push(args.join(' '))
      let result
      try {
        result = await maybeAttachPdfDeliverable(bp, sync, { onLog: (level, message) => logs.push({ level, message }) })
      } finally {
        console.warn = origWarn
        chmodSync(pptx.path, 0o644)
      }
      assert.ok(logs.some((l) => l.level === 'warn' && /plain \.pptx/.test(l.message)), `designed-deck failure is logged (got ${JSON.stringify(logs)})`)
      assert.ok(consoleWarns.some((w) => /plain \.pptx/.test(w)), 'and printed as a console warning')
      assert.ok(result.files.some((f) => f.kind === 'pptx' && f.path === pptx.path), 'the plain .pptx is still returned')
      assert.ok(readFileSync(pptx.path).equals(before), 'the plain .pptx is untouched')
      checks++
    }

    // ── 4. A throwing polish pass warns and keeps the draft; an aborted run stays quiet ──
    const draft = [{ heading: 'Intro', paragraphs: ['Original paragraph.'] }]
    const polishLogs: string[] = []
    const origWarn = console.warn
    console.warn = () => {}
    try {
      const kept = await keepOnPolishFailure('Paper voice polish', draft, new AbortController().signal, (_l, m) => polishLogs.push(m), async () => {
        throw new Error('rebuild failed')
      })
      assert.equal(kept, draft, 'a polish error returns the original draft')
      assert.ok(polishLogs.some((m) => m.includes('Paper voice polish') && m.includes('rebuild failed')), 'and says why')
      const fakeKey = `AIza${'SyFAKEKEY'}0123456789abcdef`
      await keepOnPolishFailure('Paper voice polish', draft, new AbortController().signal, (_l, m) => polishLogs.push(m), async () => {
        throw new Error(`request failed for key=${fakeKey}`)
      })
      assert.ok(!polishLogs.some((m) => m.includes(fakeKey)), 'a key inside an error message never reaches the log')
      const polished = await keepOnPolishFailure('Paper voice polish', draft, new AbortController().signal, undefined, async () => [{ heading: 'Intro', paragraphs: ['Polished.'] }])
      assert.equal(polished[0].paragraphs[0], 'Polished.', 'a polish that works is kept')
      const aborted = new AbortController()
      aborted.abort()
      const quietLogs: string[] = []
      await keepOnPolishFailure('Speaker-notes polish', draft, aborted.signal, (_l, m) => quietLogs.push(m), async () => {
        throw new Error('Aborted')
      })
      assert.equal(quietLogs.length, 0, 'an aborted run is not reported as a failure')
    } finally {
      console.warn = origWarn
    }
    checks++

    console.log('deliverable-model-and-fallbacks.test.ts')
    console.log('  ok - selected model first (generate + Refine), full source manifest, saved/Refine material past 64k, soft failures warned')
    console.log(`PASS (${checks} checks)`)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
