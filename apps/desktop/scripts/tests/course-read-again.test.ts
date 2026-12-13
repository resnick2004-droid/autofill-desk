/**
 * A scan whose text recognition stopped early on this computer is read again, once (follow-up 2 of
 * polish plan B3). Measured fault it guards: a reading cut by the time budget or a failed engine was
 * saved with the course and never read again, so the student's package kept the cut text for good.
 * And the log line's time: a document whose recognition was saved earlier took about 0.1 s, but the
 * line said 21 s (101 s live) because it measured from the read's start to the moment the reading
 * order reached it, behind a long scan at its head.
 * Checks:
 *  - which saved items are read again: stopped for time or by the engine, until read again
 *    RECOGNITION_READ_AGAIN_MAX times; never one read whole or stopped at the page limit;
 *  - what is saved after a read again: counted, the earlier copy kept when the new read got no
 *    further, the "recognised earlier" mark never saved;
 *  - the log line in plain words for each case, with the read's own time;
 *  - through a whole course read (stand-in reader, zero network): run 1 saves a cut scan and says it
 *    will be read again; run 2 reads it again (and only it), progress says so, then keeps it as it
 *    is; run 3 reads nothing; a scan stopped at the page limit is never read again;
 *  - a document whose recognition was saved, read beside a long scan at the head of the order, is
 *    logged with its own short time (fails on the code before: it said the long scan's time).
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gatherCourseFirstContext, keepAfterRead, scanReadLine } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import {
  DOCUMENT_READER_VERSION,
  RECOGNITION_READ_AGAIN_MAX,
  readAgainReason,
  type CourseItemContent,
  type CourseReadProgress,
  type DocumentReader,
  type DocumentText
} from '../../electron/services/autofill/portal/course/course-source'
import { courseReadSummary } from '../../electron/services/autofill/progress-position'
import { SCAN_COURSE, SCAN_COURSE_ASSIGNMENT, SCAN_COURSE_URL, scanCourseSource } from './scan-course-fixture'
import type { TestSuite } from './suites'

function scan(recognizedPages: number, stopped?: DocumentText['recognitionStopped'], extra: Partial<DocumentText> = {}): DocumentText {
  return {
    text: `canal trade page text `.repeat(40 * recognizedPages),
    quality: 'text',
    kind: 'pdf',
    pages: 10,
    imagePages: 10,
    recognizedPages,
    byteLength: 1000,
    ...(stopped ? { recognitionStopped: stopped } : {}),
    ...extra
  }
}
const item = (doc: DocumentText, readAgain?: number): CourseItemContent => ({
  nodeId: 'file:x',
  doc,
  readerVersion: DOCUMENT_READER_VERSION,
  ...(readAgain !== undefined ? { readAgain } : {})
})

function pureChecks(step: (name: string) => void): void {
  step('which saved scans are read again')
  assert.equal(readAgainReason(item(scan(10))), null, 'read whole: kept')
  assert.equal(readAgainReason(item(scan(8, 'pages'))), null, 'stopped at the page limit: kept (every read stops there)')
  assert.equal(readAgainReason(item(scan(3, 'time'))), 'stopped-early')
  assert.equal(readAgainReason(item(scan(3, 'engine'))), 'stopped-early')
  assert.equal(readAgainReason(item(scan(3, 'time'), RECOGNITION_READ_AGAIN_MAX)), null, 'read again already: kept as it is')
  assert.equal(readAgainReason({ nodeId: 'file:x', doc: { text: '', quality: 'scanned', kind: 'pdf', byteLength: 9 }, readerVersion: 1 }), 'older-reader')

  step('what is saved after a read again')
  const cut = item(scan(4, 'time'))
  const better = keepAfterRead(cut, item(scan(10)), 'stopped-early')
  assert.equal(better.earlier, false)
  assert.equal(better.item?.readAgain, 1, 'a read again is counted')
  assert.equal(better.item?.doc?.recognizedPages, 10)
  const worse = keepAfterRead(cut, item(scan(2, 'time')), 'stopped-early')
  assert.equal(worse.earlier, true, 'a read again that got less keeps the earlier copy')
  assert.equal(worse.item?.doc?.recognizedPages, 4)
  assert.equal(worse.item?.readAgain, 1, 'and is counted all the same')
  const failed = keepAfterRead(cut, null, 'stopped-early')
  assert.equal(failed.item?.doc?.recognizedPages, 4, 'a read again that failed keeps the earlier copy')
  assert.equal(failed.item?.readAgain, 1)
  const first = keepAfterRead(null, item(scan(10, undefined, { recognizedEarlier: true })), null)
  assert.equal(first.item?.readAgain, undefined, 'a first read is not a read again')
  assert.equal(first.item?.doc?.recognizedEarlier, undefined, 'the "recognised earlier" mark is not saved')

  step('the log line says what happened, in plain words, with the read’s own time')
  const line = (doc: DocumentText, o: Partial<Parameters<typeof scanReadLine>[2]> = {}, readAgain?: number): string =>
    scanReadLine('Locks and Ledgers', item(doc, readAgain), { ownMs: 2400, again: null, ...o }) ?? ''
  assert.match(line(scan(10)), /read whole, 10 page\(s\).*\(2 s\); saved, so it is not done again/)
  assert.match(line(scan(8, 'pages')), /stopped at the page limit \(8 of 10 pages\)/)
  assert.match(line(scan(3, 'time')), /stopped early \(ran out of time\) after 3 of 10 pages \(2 s\); saved for now and will be read again next time/)
  assert.match(line(scan(3, 'engine')), /stopped early \(the text recognition engine failed\)/)
  assert.match(line(scan(5, 'time'), { again: 'stopped-early' }, 1), /read again because it stopped early last time: stopped early .* already read again, so it is kept as it is/)
  assert.match(line(scan(10), { again: 'stopped-early' }, 1), /read again because it stopped early last time: read whole/)
  assert.match(line(scan(4, 'time'), { again: 'stopped-early', keptEarlier: true }, 1), /got no further, so the earlier 4 of 10 page\(s\) are kept as they are/)
  assert.match(line(scan(10), { fromSaved: true, ownMs: 80 }), /recognised earlier on this computer and taken from there \(0 s\)/)
  assert.equal(scanReadLine('Syllabus', { nodeId: 's', doc: { text: 'x', quality: 'text', kind: 'text', byteLength: 1 } }, { ownMs: 1, again: null }), null, 'not a scan: no line')

  step('progress says a document is being read again')
  const doc = courseReadSummary({ kind: 'document', title: 'Locks', index: 2, total: 9, again: 'stopped-early' }, 'HIST 230', 'Final Paper')
  assert.match(doc.detail, /Document 2 of 9: Locks · reading it again: last time it stopped before the end/)
  const pages = courseReadSummary({ kind: 'pages', title: 'Locks', index: 2, total: 9, page: 3, pageTotal: 10, again: 'stopped-early' }, 'HIST 230', 'Final Paper')
  assert.match(pages.detail, /page 3 of 10 read .* reading it again/)
  assert.doesNotMatch(courseReadSummary({ kind: 'document', title: 'Locks', index: 2, total: 9 }, '', '').detail, /again/)
}

type Read = { nodeId: string; start: number; end: number }

/** One course read with the given stand-in scans; the store is kept between runs. */
async function readCourse(
  dir: string,
  doc: (nodeId: string) => { ms: number; doc: DocumentText }
): Promise<{ reads: Read[]; logs: string[]; events: CourseReadProgress[] }> {
  const reads: Read[] = []
  const logs: string[] = []
  const events: CourseReadProgress[] = []
  const reader: DocumentReader = async (bytes, name, opts) => {
    if (name.endsWith('.txt')) return { text: bytes.toString('utf8'), quality: 'text', kind: 'text', byteLength: bytes.length }
    const id = bytes.toString('utf8')
    const { ms, doc: d } = doc(id)
    await new Promise((r) => setTimeout(r, ms))
    opts?.onPages?.(d.recognizedPages ?? 0, d.imagePages ?? 0)
    // Each scan's text is its own, so no two are taken for the same document
    return { ...d, text: `${id.replace(/\W/g, ' ')} ${d.text}` }
  }
  await gatherCourseFirstContext({
    course: { name: SCAN_COURSE, courseUrl: SCAN_COURSE_URL },
    assignment: SCAN_COURSE_ASSIGNMENT,
    sources: [scanCourseSource((id) => Buffer.from(id), reads)],
    ctx: {
      fetch: {
        get: async () => {
          throw new Error('no network in tests')
        }
      },
      readDocument: reader,
      signal: new AbortController().signal,
      onLog: (_l, m) => logs.push(m)
    },
    store: new CourseSnapshotStore(dir),
    onProgress: (e) => events.push(e)
  })
  return { reads, logs, events }
}

const CUT = 'file:m1-r1'
const LIMIT = 'file:m2-r1'
const ENGINE = 'file:m3-r2'

async function courseChecks(step: (name: string) => void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'af-read-again-'))
  try {
    const store = new CourseSnapshotStore(dir)
    const scanned = (n: string): boolean => n.startsWith('file:m')

    step('run 1: a cut scan is saved, and the log says it will be read again')
    const r1 = await readCourse(dir, (id) =>
      id === CUT ? { ms: 30, doc: scan(3, 'time') } : id === LIMIT ? { ms: 30, doc: scan(8, 'pages') } : id === ENGINE ? { ms: 30, doc: scan(2, 'engine') } : { ms: 10, doc: scan(10) }
    )
    assert.ok(r1.reads.some((r) => r.nodeId === CUT))
    assert.equal(store.loadItem(SCAN_COURSE, CUT)?.doc?.recognitionStopped, 'time', 'why it stopped is saved')
    assert.equal(store.loadItem(SCAN_COURSE, CUT)?.readAgain, undefined)
    assert.ok(r1.logs.some((l) => l.includes('“Locks and Ledgers - Fenwright”') && l.includes('will be read again next time')), r1.logs.join('\n'))
    assert.ok(r1.logs.some((l) => l.includes('stopped at the page limit (8 of 10 pages)')))
    assert.ok(r1.logs.some((l) => /read whole, 10 page/.test(l)))

    step('run 2: only the scans that stopped early are read again; progress says so; then they are kept')
    const r2 = await readCourse(dir, (id) => (id === CUT ? { ms: 30, doc: scan(5, 'time') } : id === ENGINE ? { ms: 30, doc: scan(10) } : { ms: 10, doc: scan(10) }))
    assert.deepEqual(r2.reads.filter((r) => scanned(r.nodeId)).map((r) => r.nodeId).sort(), [CUT, ENGINE].sort(), 'only the cut scans are read again')
    assert.ok(r2.events.some((e) => e.kind === 'document' && e.title.startsWith('Locks and Ledgers') && e.again === 'stopped-early'), 'progress says it is read again')
    assert.ok(!r2.events.some((e) => e.kind === 'document' && e.title.startsWith('The Towpath') && e.again), 'a scan read whole is not')
    const cutNow = store.loadItem(SCAN_COURSE, CUT)
    assert.equal(cutNow?.readAgain, 1)
    assert.equal(cutNow?.doc?.recognizedPages, 5, 'the further read is saved')
    assert.equal(store.loadItem(SCAN_COURSE, ENGINE)?.doc?.recognitionStopped, undefined, 'the engine failure read whole the second time')
    assert.ok(r2.logs.some((l) => l.includes('“Locks and Ledgers - Fenwright” is a scan, read again because it stopped early last time') && l.includes('already read again, so it is kept as it is')), r2.logs.join('\n'))

    step('run 3: nothing is read again')
    const r3 = await readCourse(dir, () => ({ ms: 10, doc: scan(10) }))
    assert.deepEqual(r3.reads.filter((r) => scanned(r.nodeId)).map((r) => r.nodeId), [], 'a scan read again once is kept as it is')
    assert.equal(store.loadItem(SCAN_COURSE, CUT)?.doc?.recognizedPages, 5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  step('a document recognised earlier, read beside a long scan at the head, is logged with its own time')
  const dir2 = mkdtempSync(join(tmpdir(), 'af-read-again-'))
  try {
    const LONG_MS = 2600
    const r = await readCourse(dir2, (id) => (id === CUT ? { ms: LONG_MS, doc: scan(10) } : { ms: 20, doc: scan(10, undefined, { recognizedEarlier: true }) }))
    const behind = r.reads.filter((x) => x.nodeId !== CUT && x.nodeId.startsWith('file:m'))
    const long = r.reads.find((x) => x.nodeId === CUT)!
    assert.ok(behind.some((x) => x.end < long.end), 'saved documents were read while the long scan was')
    const savedLines = r.logs.filter((l) => l.includes('recognised earlier on this computer'))
    assert.ok(savedLines.length >= 3, r.logs.join('\n'))
    for (const l of savedLines) assert.match(l, /\(0 s\)/, `its own time, not the wait behind the long scan: ${l}`)
    assert.ok(r.logs.some((l) => l.includes('“Locks and Ledgers - Fenwright”') && /read whole.*\(3 s\)/.test(l)))
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'course read again: a scan cut short by time or a failed engine is read again once, logged in plain words',
  run: async (ctx) => {
    const step = ctx.step ?? (() => {})
    pureChecks(step)
    await courseChecks(step)
  }
}
