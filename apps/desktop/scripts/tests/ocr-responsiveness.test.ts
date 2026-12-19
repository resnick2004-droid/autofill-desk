/**
 * Reading a scan-heavy course keeps the app responsive and is fast the second time (polish plan B3).
 * Measured fault it guards: a whole-course task on a real course took 995 s, nearly all of it text
 * recognition of scanned readings, with the page pictures decoded and laid out in the app's main
 * thread (0.1–0.4 s per 300 dpi page with nothing else able to run: menus, the status bar, the
 * dev harness all waited) and nothing kept between runs unless the eval asked for it.
 *
 * Checks:
 *  - (c) while a 20-page 300 dpi scan is recognised, the main event loop's p99 delay stays under
 *    100 ms (the pictures are made in the page-picture thread), and the text is byte for byte the
 *    text the same pages give when the pictures are made in the calling thread; and with four
 *    engines reading three documents at once (p99 and max printed; one live sample of 485 ms was
 *    not reproduced here, docs/decisions.md 2026-12-12);
 *  - two documents at once give the same texts as one after the other;
 *  - (b) a recognised scan is served from the saved results on a second read after the engines and
 *    threads are stopped (nothing kept in memory), the size cap removes the results used least
 *    recently first, and AUTOFILL_OCR_CACHE_DIR still wins and is never pruned.
 * Scans are built from the fixture's page pictures (scan-fixture.ts); temp folders only; zero
 * network, zero model calls.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import {
  configureSavedRecognition,
  OCR_LIMITS,
  pruneSavedResults,
  recognizePdfPages,
  setPictureThreadForTest,
  shutdownTextRecognition,
  textRecognitionStats
} from '../../electron/services/autofill/portal/documents/text-recognition'
import { buildLongScan } from './scan-fixture'
import type { TestSuite } from './suites'

const ms = (ns: number): number => Math.round(ns / 1e5) / 10

function jsonFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
}

async function run(step: (name: string) => void): Promise<void> {
  assert.equal(process.env.AUTOFILL_OCR_CACHE_DIR, undefined, 'no saved-results folder in tests by default')
  configureSavedRecognition({ dir: null })

  step('the page pictures are made off the main thread, and give the same text as on it')
  const small = buildLongScan(4, 'identity')
  setPictureThreadForTest(false)
  const here = await readDocument(small, 'identity.pdf')
  setPictureThreadForTest(true)
  const t0 = textRecognitionStats()
  const there = await readDocument(small, 'identity.pdf')
  assert.equal(textRecognitionStats().threadPictures - t0.threadPictures, 4, 'all four pictures came from the page-picture thread')
  assert.equal(here.quality, 'text')
  assert.equal(there.text, here.text, 'byte-identical text whichever thread makes the pictures')
  assert.equal(there.recognizedPages, here.recognizedPages)

  step('(c) a 20-page 300 dpi scan: the main event loop stays responsive')
  const heavy = buildLongScan(20, 'responsive', { heavy: true })
  const before = textRecognitionStats()
  const h = monitorEventLoopDelay({ resolution: 10 })
  h.enable()
  const started = Date.now()
  const doc = await readDocument(heavy, 'heavy-scan.pdf')
  const took = Date.now() - started
  h.disable()
  const after = textRecognitionStats()
  console.log(
    `    20-page 300 dpi scan: ${took} ms; main event loop delay p50 ${ms(h.percentile(50))} ms, p99 ${ms(h.percentile(99))} ms, max ${ms(h.max)} ms (10 ms sampling)`
  )
  assert.equal(doc.quality, 'text')
  assert.equal(doc.recognizedPages, 20)
  assert.equal(after.threadPictures - before.threadPictures, 20)
  assert.ok(h.percentile(99) < 100e6, `p99 event-loop delay ${ms(h.percentile(99))} ms (bound 100 ms)`)

  step('(c) four engines reading three documents at once: the main event loop stays responsive')
  {
    // Everything the main thread does per page (handing pages to four engines, putting texts back,
    // the look-ahead of pictures) and per document (hash, saved result): measured, p99 and max kept
    const engines = OCR_LIMITS.engines
    const h3 = monitorEventLoopDelay({ resolution: 10 })
    let longest = 0
    let last = 0
    let gapTimer: ReturnType<typeof setInterval> | undefined
    try {
      OCR_LIMITS.engines = 4
      const trio = [buildLongScan(12, 'resp-heavy', { heavy: true }), buildLongScan(8, 'resp-colour', { colour: true }), buildLongScan(6, 'resp-light')]
      last = performance.now()
      gapTimer = setInterval(() => {
        const t = performance.now()
        longest = Math.max(longest, t - last)
        last = t
      }, 2)
      h3.enable()
      const t3 = Date.now()
      const read = await Promise.all(trio.map((d, i) => readDocument(d, `resp-${i}.pdf`)))
      h3.disable()
      clearInterval(gapTimer)
      console.log(
        `    4 engines, 3 documents (26 pages): ${Date.now() - t3} ms; main event loop delay p99 ${ms(h3.percentile(99))} ms, max ${ms(h3.max)} ms; longest gap between 2 ms ticks ${Math.round(longest)} ms`
      )
      assert.ok(read.every((d) => d.quality === 'text' && !d.recognitionStopped))
      assert.ok(h3.percentile(99) < 100e6, `p99 event-loop delay ${ms(h3.percentile(99))} ms (bound 100 ms)`)
    } finally {
      if (gapTimer) clearInterval(gapTimer)
      OCR_LIMITS.engines = engines
    }
  }

  step('two documents at once give the texts of one after the other')
  const savedEngines = OCR_LIMITS.engines
  try {
    const a = buildLongScan(3, 'pair-a')
    const b = buildLongScan(5, 'pair-b')
    OCR_LIMITS.engines = 1
    const serialA = await recognizePdfPages(a, [1, 2, 3])
    const serialB = await recognizePdfPages(b, [1, 2, 3, 4, 5])
    OCR_LIMITS.engines = 2
    const m0 = textRecognitionStats().mostAtOnce
    const [pa, pb] = await Promise.all([recognizePdfPages(a, [1, 2, 3]), recognizePdfPages(b, [1, 2, 3, 4, 5])])
    assert.deepEqual(pa!.pageTexts, serialA!.pageTexts)
    assert.deepEqual(pb!.pageTexts, serialB!.pageTexts)
    assert.ok(!pa!.stoppedBy && !pb!.stoppedBy)
    assert.ok(Math.max(m0, textRecognitionStats().mostAtOnce) >= 2, 'both documents were recognised at once')
    // A third document waits for an engine without its budget running out
    OCR_LIMITS.engines = 1
    const waited = await Promise.all([recognizePdfPages(a, [1, 2, 3], { budgetMs: 60_000 }), recognizePdfPages(b, [1, 2], { budgetMs: 60_000 })])
    assert.ok(waited.every((r) => r && !r.stoppedBy), 'a document waiting for the engine is not cut short')
  } finally {
    OCR_LIMITS.engines = savedEngines
    setPictureThreadForTest(null)
  }

  step('(b) a recognised scan is read from the saved results after a restart')
  const dir = mkdtempSync(join(tmpdir(), 'af-ocr-saved-'))
  try {
    configureSavedRecognition({ dir })
    const scanA = buildLongScan(2, 'saved-a')
    const s0 = textRecognitionStats()
    const first = await readDocument(scanA, 'reading-a.pdf')
    assert.equal(first.quality, 'text')
    assert.equal(textRecognitionStats().enginePages - s0.enginePages, 2)
    assert.equal(jsonFiles(dir).length, 1, 'one saved result')
    // A fresh process-level state: engines and threads stopped, nothing of the scan kept in memory
    await shutdownTextRecognition()
    const s1 = textRecognitionStats()
    const t = Date.now()
    const second = await readDocument(scanA, 'reading-a.pdf')
    const secondMs = Date.now() - t
    assert.equal(second.text, first.text, 'the saved text is what recognition gave')
    assert.equal(second.recognizedPages, first.recognizedPages)
    assert.equal(textRecognitionStats().enginePages, s1.enginePages, 'no page recognised again')
    assert.equal(textRecognitionStats().engineStarts, s1.engineStarts, 'no engine started')
    assert.equal(textRecognitionStats().savedHits - s1.savedHits, 1)
    console.log(`    saved results: first read ${first.recognizedPages} pages recognised, second read ${secondMs} ms from the saved result`)
    assert.ok(secondMs < 3_000, `second read took ${secondMs} ms`)

    step('(b) the size cap removes the results used least recently first')
    const fileA = join(dir, jsonFiles(dir)[0])
    const sizeA = statSync(fileA).size
    // A was used an hour ago; B is new: with room for about one result, A goes
    const hourAgo = new Date(Date.now() - 3_600_000)
    utimesSync(fileA, hourAgo, hourAgo)
    configureSavedRecognition({ dir, maxBytes: Math.round(sizeA * 1.5) })
    const scanB = buildLongScan(2, 'saved-b')
    await readDocument(scanB, 'reading-b.pdf')
    const left = jsonFiles(dir)
    assert.equal(left.length, 1, `one result kept under the cap (${left.length})`)
    assert.ok(!left.includes(fileA.split('/').pop()!), 'the result used least recently went first')
    // Reading A again recognises it again (it was pruned) and B, now the older one, goes
    const s2 = textRecognitionStats()
    await readDocument(scanA, 'reading-a.pdf')
    assert.equal(textRecognitionStats().enginePages - s2.enginePages, 2)
    assert.equal(jsonFiles(dir).length, 1)
    // A result just used counts as new: pruning keeps it over an older unused one
    const kept = join(dir, jsonFiles(dir)[0])
    utimesSync(kept, hourAgo, hourAgo)
    configureSavedRecognition({ dir, maxBytes: 10 * 1024 * 1024 })
    await readDocument(scanB, 'reading-b.pdf') // saved again (B was pruned)
    const bFile = jsonFiles(dir).map((f) => join(dir, f)).find((f) => f !== kept)!
    const twoHoursAgo = new Date(Date.now() - 7_200_000)
    utimesSync(bFile, twoHoursAgo, twoHoursAgo)
    const hits = textRecognitionStats().savedHits
    await readDocument(scanA, 'reading-a.pdf') // a hit on A: A's time becomes now
    assert.equal(textRecognitionStats().savedHits - hits, 1)
    assert.equal(pruneSavedResults(dir, statSync(kept).size), 1)
    assert.deepEqual(
      jsonFiles(dir).map((f) => join(dir, f)),
      [kept],
      'the result just used is kept; the older unused one is removed'
    )

    step('(b) AUTOFILL_OCR_CACHE_DIR wins over the app folder and is never pruned')
    const envDir = mkdtempSync(join(tmpdir(), 'af-ocr-env-'))
    process.env.AUTOFILL_OCR_CACHE_DIR = envDir
    try {
      configureSavedRecognition({ dir, maxBytes: 1 })
      const inApp = jsonFiles(dir).length
      await recognizePdfPages(scanA, [1])
      await recognizePdfPages(scanB, [2])
      assert.equal(jsonFiles(envDir).length, 2, 'both results saved in the named folder, none pruned')
      assert.equal(jsonFiles(dir).length, inApp, 'nothing written to the app folder while the variable is set')
    } finally {
      delete process.env.AUTOFILL_OCR_CACHE_DIR
      rmSync(envDir, { recursive: true, force: true })
    }
  } finally {
    configureSavedRecognition({ dir: null })
    rmSync(dir, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'scanned readings: responsive while recognised, saved between runs, several at once',
  run: async (ctx) => {
    try {
      await run(ctx.step ?? (() => {}))
    } finally {
      setPictureThreadForTest(null)
      configureSavedRecognition({ dir: null })
      await shutdownTextRecognition()
    }
  }
}
