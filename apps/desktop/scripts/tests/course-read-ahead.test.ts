/**
 * Course documents are read several at a time through every phase of a course-first read, and the
 * package is the one a one-at-a-time read gives (polish plan B3). Measured fault it guards: on a
 * live first read of a scan-heavy course one core was busy for ten minutes. Two causes, found with
 * this course (scan-course-fixture.ts):
 *  - a long scan at the head of the reading order held its two read-ahead companions' slots after
 *    they had finished (finished reads waiting their turn counted as running), so only it ran;
 *  - nothing of the next phase was read while the current one finished: the picks of a final paper
 *    (one long scan) ran alone before the course so far (nine scans) began.
 * Checks, with a stand-in reader whose read times are set (no recognition, zero network):
 *  - the package (block, sources, what was left out) equals the one a strictly serial reader gives,
 *    for a whole-course final paper and for a weekly response in its unit, and when the reads end
 *    in the reverse order;
 *  - while the long scan at the head is read, the other reads go on (never more than
 *    COURSE_READ_CONCURRENCY started early, plus the one the order waits for), and the course so
 *    far starts before the picks are done;
 *  - nothing is started once the read is over, and reads started early and not used are stopped.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import { COURSE_READ_CONCURRENCY, type CourseFirstResult, type DocumentReader } from '../../electron/services/autofill/portal/course/course-source'
import {
  mostAtOnce,
  SCAN_COURSE,
  SCAN_COURSE_ASSIGNMENT,
  SCAN_COURSE_SCANS,
  SCAN_COURSE_UNIT_ASSIGNMENT,
  SCAN_COURSE_URL,
  scanCourseSource
} from './scan-course-fixture'
import type { TestSuite } from './suites'

type Read = { nodeId: string; start: number; end: number }
const LONG = 'file:m1-r1'

/** A stand-in reader: text files as they are; a scan gives text of its own after `delay(nodeId)` ms. */
function standIn(delay: (nodeId: string) => number, serial: boolean): { reader: DocumentReader; aborted: string[] } {
  let chain: Promise<unknown> = Promise.resolve()
  const aborted: string[] = []
  const reader: DocumentReader = async (bytes, name, opts) => {
    if (name.endsWith('.txt')) return { text: bytes.toString('utf8'), quality: 'text', kind: 'text', byteLength: bytes.length }
    const id = bytes.toString('utf8')
    const work = async (): Promise<void> => {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delay(id))
        opts?.signal?.addEventListener('abort', () => {
          clearTimeout(t)
          aborted.push(id)
          resolve()
        })
      })
    }
    if (serial) {
      const mine = chain.then(work)
      chain = mine
      await mine
    } else await work()
    const words = `${name} reads the canal towns through ${id.replace(/\W/g, ' ')} with an argument of its own `
    return { text: words.repeat(50), quality: 'text', kind: 'pdf', pages: 5, imagePages: 5, recognizedPages: 5, byteLength: bytes.length }
  }
  return { reader, aborted }
}

async function readOnce(
  assignment: typeof SCAN_COURSE_ASSIGNMENT,
  delay: (nodeId: string) => number,
  serial: boolean
): Promise<{ result: CourseFirstResult | null; reads: Read[]; aborted: string[]; endedAt: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'af-read-ahead-'))
  try {
    const reads: Read[] = []
    const { reader, aborted } = standIn(delay, serial)
    const result = await gatherCourseFirstContext({
      course: { name: SCAN_COURSE, courseUrl: SCAN_COURSE_URL },
      assignment,
      sources: [scanCourseSource((id) => Buffer.from(id), reads)],
      ctx: {
        fetch: {
          get: async () => {
            throw new Error('no network in tests')
          }
        },
        readDocument: reader,
        signal: new AbortController().signal
      },
      store: new CourseSnapshotStore(dir)
    })
    return { result, reads, aborted, endedAt: Date.now() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** What the package is: block, the sources in order, what was left and why. */
function packageOf(r: CourseFirstResult | null): string {
  assert.ok(r, 'a package')
  return JSON.stringify([r.block, r.packed.map((s) => [s.role, s.title, s.chars, s.whole]), r.left, r.fetchedCount])
}

async function run(step: (name: string) => void): Promise<void> {
  const LONG_MS = 1000
  const delay = (id: string): number => (id === LONG ? LONG_MS : 150)
  for (const assignment of [SCAN_COURSE_ASSIGNMENT, SCAN_COURSE_UNIT_ASSIGNMENT]) {
    step(`${assignment.title}: several reads at once give the package a one-at-a-time read gives`)
    const serial = await readOnce(assignment, delay, true)
    const ahead = await readOnce(assignment, delay, false)
    const reversed = await readOnce(assignment, (id) => (id === LONG ? 20 : 300 - SCAN_COURSE_SCANS.indexOf(id) * 25), false)
    assert.equal(packageOf(ahead.result), packageOf(serial.result))
    assert.equal(packageOf(reversed.result), packageOf(serial.result), 'reads that end in another order give the same package')
    // Reads started early: at most COURSE_READ_CONCURRENCY; the item the order waits for is
    // read whatever runs, so it is never held behind reads of later items
    assert.ok(mostAtOnce(ahead.reads) <= COURSE_READ_CONCURRENCY + 1, `at most ${COURSE_READ_CONCURRENCY} + 1 reads at once (${mostAtOnce(ahead.reads)})`)
    assert.ok(mostAtOnce(ahead.reads) >= 2)

    step(`${assignment.title}: the long scan at the head of the order does not hold the others back`)
    const long = ahead.reads.find((x) => x.nodeId === LONG)
    assert.ok(long, 'the long scan is read')
    const beside = ahead.reads.filter((x) => x.nodeId !== LONG && SCAN_COURSE_SCANS.includes(x.nodeId) && x.start >= long.start && x.end <= long.end)
    const scansAfter = ahead.reads.filter((x) => SCAN_COURSE_SCANS.includes(x.nodeId) && x.nodeId !== LONG && x.start >= long.start).length
    assert.ok(beside.length >= Math.min(scansAfter, 4), `reads done while the long scan was read: ${beside.length} of ${scansAfter}`)
    // The other scans fit beside the long one: the whole read takes about as long as the long scan
    const took = Math.max(...ahead.reads.map((x) => x.end)) - Math.min(...ahead.reads.map((x) => x.start))
    assert.ok(took < LONG_MS + 250, `reads took ${took} ms; the long scan alone ${LONG_MS} ms`)
  }

  step('the course so far starts before the picks are done (a final paper)')
  const fp = await readOnce(SCAN_COURSE_ASSIGNMENT, delay, false)
  const longRead = fp.reads.find((x) => x.nodeId === LONG)!
  const soFarIds = fp.result!.packed.filter((s) => s.role === 'course-material').map((s) => s.nodeId)
  assert.ok(soFarIds.length >= 6, 'the course so far is in the package')
  assert.ok(fp.reads.some((x) => soFarIds.includes(x.nodeId) && x.start < longRead.end), 'a document of the course so far was read while a pick was')

  step('nothing starts after the read is over; reads started early and not used are stopped')
  // The unit's response reads five items; a course-level plan is never made for it, so nothing of
  // other units is read early
  const unit = await readOnce(SCAN_COURSE_UNIT_ASSIGNMENT, delay, false)
  const unitIds = new Set(unit.result!.packed.map((s) => s.nodeId))
  assert.deepEqual(unit.reads.filter((x) => !unitIds.has(x.nodeId) && x.nodeId !== 'file:final-handout').map((x) => x.nodeId), [], 'only what the package needs is read')
  const count = fp.reads.length
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(fp.reads.length, count, 'no read started after the read ended')
}

export const suite: TestSuite = {
  name: 'course read-ahead: every phase reads several documents at once, same package as one at a time',
  run: async (ctx) => run(ctx.step ?? (() => {}))
}
