/**
 * The pages of one scanned document are recognised on several engines at once, and engines are
 * shared fairly between documents (polish plan B3, second step). Measured fault it guards: a live
 * first read of a scan-heavy course ran at one core for ten minutes, because each document's pages
 * went through one engine in order and at most two documents were read at a time.
 *
 * Checks:
 *  - the engine count follows the computer (cores less two, an eighth of memory, at most four);
 *  - the text is the same, byte for byte, with one engine reading the pages in order and with
 *    several engines taking them as they come: a 20-page light scan, a 20-page 300 dpi scan, and
 *    three documents read at once (same hash of page texts, page count and mean confidence);
 *  - progress counts up by one per page (1, 2, … N) whatever page ends first;
 *  - a short document started after a long one ends first (engines interleave documents);
 *  - a document whose recognition is saved is served at once while a long scan holds every engine
 *    and the picture thread (live, such documents were logged at 101 s: the log measured the wait
 *    for their turn in the reading order, not the read; course-read-again.test.ts);
 *  - a cancel stops every engine working for the document and the next read works.
 * Scans are built from the fixture's page pictures (scan-fixture.ts); zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chooseEngineCount,
  configureSavedRecognition,
  documentBudgetMs,
  MAX_ENGINES,
  OCR_LIMITS,
  recognizePdfPages,
  shutdownTextRecognition,
  textRecognitionStats,
  type RecognizedPdf
} from '../../electron/services/autofill/portal/documents/text-recognition'
import { buildLongScan } from './scan-fixture'
import type { TestSuite } from './suites'

const GB = 1024 ** 3
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

/** What the reader takes from a recognition: every page's text, the page count, the confidence, why it stopped. */
function hashOf(r: RecognizedPdf | null): string {
  assert.ok(r, 'recognised')
  return createHash('sha256')
    .update(JSON.stringify([r.pageTexts, r.pagesRecognized, r.pagesTotal, r.meanConfidence ?? null, r.stoppedBy ?? null]))
    .digest('hex')
    .slice(0, 16)
}

async function withEngines<T>(n: number, f: () => Promise<T>): Promise<T> {
  const saved = OCR_LIMITS.engines
  OCR_LIMITS.engines = n
  try {
    return await f()
  } finally {
    OCR_LIMITS.engines = saved
  }
}

async function run(step: (name: string) => void): Promise<void> {
  configureSavedRecognition({ dir: null })
  const many = Math.max(2, Math.min(MAX_ENGINES, 4))

  step('the engine count follows the computer')
  assert.equal(chooseEngineCount(2, 16 * GB), 1, 'two cores: the main thread and the pictures take them; one engine still')
  assert.equal(chooseEngineCount(4, 16 * GB), 2)
  assert.equal(chooseEngineCount(6, 16 * GB), 4)
  assert.equal(chooseEngineCount(10, 16 * GB), 4)
  // The time budget follows the pages to read: a long reading is bounded by the page limit, not by
  // how loaded the engines are (measured fault: 24 of 27 and 49 of 88 pages read under four engines)
  assert.equal(documentBudgetMs(3), OCR_LIMITS.budgetMs, 'a short document keeps the flat budget')
  assert.equal(documentBudgetMs(27), 27 * OCR_LIMITS.pageBudgetMs)
  assert.equal(documentBudgetMs(OCR_LIMITS.maxPages), OCR_LIMITS.maxPages * OCR_LIMITS.pageBudgetMs)
  assert.ok(OCR_LIMITS.pageBudgetMs >= 2 * 8_000, 'at least twice the slowest page time measured under load (8 s)')
  assert.equal(chooseEngineCount(64, 64 * GB), MAX_ENGINES, 'capped')
  assert.equal(chooseEngineCount(10, 4 * GB), 3, 'an eighth of 4 GB holds three engines')
  assert.equal(chooseEngineCount(10, 2 * GB), 1)
  assert.equal(chooseEngineCount(1, 0), 1)
  assert.ok(OCR_LIMITS.engines >= 1 && OCR_LIMITS.engines <= MAX_ENGINES)

  for (const [label, scan] of [
    ['20-page light scan', buildLongScan(20, 'parallel-light')],
    ['20-page 300 dpi scan', buildLongScan(20, 'parallel-heavy', { heavy: true })]
  ] as const) {
    step(`${label}: one engine reads the pages in order`)
    const t1 = Date.now()
    const one = await withEngines(1, () => recognizePdfPages(scan, range(20)))
    const oneMs = Date.now() - t1
    step(`${label}: ${many} engines give the text one engine gave`)
    const progress: number[] = []
    let startedWith = 0
    const s0 = textRecognitionStats()
    const t2 = Date.now()
    const several = await withEngines(many, () =>
      recognizePdfPages(scan, range(20), {
        onStart: (of) => (startedWith = of),
        onPage: (done, of) => {
          assert.equal(of, 20)
          progress.push(done)
        }
      })
    )
    const severalMs = Date.now() - t2
    assert.equal(hashOf(several), hashOf(one), `${label}: same pages, count, confidence`)
    assert.equal(several!.pagesRecognized, 20)
    assert.ok(several!.pageTexts.filter((t) => t.length > 100).length >= 15, 'the pages carry text')
    assert.ok(textRecognitionStats().mostPagesAtOnce >= 2, 'pages of one document were on several engines at once')
    assert.equal(textRecognitionStats().enginePages - s0.enginePages, 20)
    assert.equal(startedWith, 20)
    assert.deepEqual(progress, range(20), 'progress counts up by one per page')
    console.log(`    ${label}: 1 engine ${oneMs} ms, ${many} engines ${severalMs} ms, same hash ${hashOf(one)}`)
  }

  step('three documents read at once give the texts each gives alone on one engine')
  const docs = [buildLongScan(3, 'trio-a'), buildLongScan(6, 'trio-b'), buildLongScan(9, 'trio-c', { heavy: true })]
  const alone: string[] = []
  for (const d of docs) alone.push(hashOf(await withEngines(1, () => recognizePdfPages(d, range(9)))))
  const together = await withEngines(many, () => Promise.all(docs.map((d) => recognizePdfPages(d, range(9)))))
  assert.deepEqual(together.map(hashOf), alone)

  step('a short document started after a long one is not held behind it')
  const long = buildLongScan(16, 'fair-long')
  const short = buildLongScan(2, 'fair-short')
  const ends: Record<string, number> = {}
  await withEngines(2, () =>
    Promise.all([
      recognizePdfPages(long, range(16)).then(() => (ends.long = Date.now())),
      new Promise((r) => setTimeout(r, 50)).then(() => recognizePdfPages(short, range(2)).then(() => (ends.short = Date.now())))
    ])
  )
  assert.ok(ends.short < ends.long, 'the short document ended first')

  step('a document whose recognition is saved is read at once while a long scan holds every engine')
  {
    const dir = mkdtempSync(join(tmpdir(), 'af-ocr-beside-'))
    try {
      configureSavedRecognition({ dir })
      const savedDoc = buildLongScan(4, 'beside-saved')
      const first = await withEngines(many, () => recognizePdfPages(savedDoc, range(4)))
      const longScan = buildLongScan(16, 'beside-long', { heavy: true })
      let savedMs = -1
      let longMs = -1
      const w0 = textRecognitionStats()
      const t = Date.now()
      await withEngines(many, () =>
        Promise.all([
          recognizePdfPages(longScan, range(16)).then(() => (longMs = Date.now() - t)),
          // Asked once the long scan's pages fill every engine and the picture look-ahead
          new Promise((r) => setTimeout(r, 400)).then(async () => {
            const t1 = Date.now()
            const again = await recognizePdfPages(savedDoc, range(4))
            savedMs = Date.now() - t1
            assert.equal(hashOf(again), hashOf(first))
            assert.ok(again?.fromSaved)
          })
        ])
      )
      const w1 = textRecognitionStats()
      console.log(
        `    beside a 16-page 300 dpi scan (${longMs} ms): saved document ${savedMs} ms; engines waited ${w1.pictureWaitMs - w0.pictureWaitMs} ms for pictures, made in ${w1.pictureMs - w0.pictureMs} ms`
      )
      assert.ok(savedMs >= 0 && savedMs < 500, `the saved document took ${savedMs} ms`)
    } finally {
      configureSavedRecognition({ dir: null })
      rmSync(dir, { recursive: true, force: true })
    }
  }

  step('a cancel stops the document on every engine; the next read works')
  const ctl = new AbortController()
  const cancelled = await withEngines(many, () =>
    recognizePdfPages(buildLongScan(12, 'cancel-me'), range(12), {
      signal: ctl.signal,
      onPage: (done) => {
        if (done === 2) ctl.abort()
      }
    })
  )
  assert.equal(cancelled?.stoppedBy, 'cancel')
  assert.ok(cancelled!.pagesRecognized < 12)
  const after = await withEngines(many, () => recognizePdfPages(buildLongScan(3, 'after-cancel'), range(3)))
  assert.ok(after && !after.stoppedBy && after.pagesRecognized === 3)
}

export const suite: TestSuite = {
  name: 'scanned readings: pages of one document on several engines, same text, fair between documents',
  run: async (ctx) => {
    try {
      await run(ctx.step ?? (() => {}))
    } finally {
      await shutdownTextRecognition()
    }
  }
}
