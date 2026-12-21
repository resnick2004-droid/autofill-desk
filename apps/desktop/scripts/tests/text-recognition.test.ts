/**
 * Local text recognition of scanned PDFs (portal/documents/text-recognition.ts, used by portal/documents/document-reader.ts).
 * Measured fault it fixes: 34 scanned readings in two real courses (pages that are pictures, no text
 * layer) reached the model as nothing — the reader returned `scanned` with empty text and the course
 * package left them out.
 *
 * Fixture: fixtures/scanned-reading.pdf, four pages of invented prose (fixtures/scanned-reading.txt)
 * drawn as page pictures with no text layer — a colour JPEG at 150 dpi tilted 0.4°, a 1-bit picture
 * at 200 dpi, a 1-bit stencil mask stored sideways on a /Rotate 90 page, and a CCITT Group 4 fax
 * picture — made by fixtures/make-scanned-reading.mjs (see its header). Measured word accuracy on
 * it: 98.7% (547 of 554 words, in order); the floor asserted here is 93%.
 *
 * Second fault (NOT-69): a PDF whose text is drawn in bitmap fonts, as old LaTeX exports are (a 2011
 * university exam of 19 pages), came back unreadable with no text at all. Fixture:
 * fixtures/bitmap-font-exam.pdf, an invented two-page practice exam (fixtures/bitmap-font-exam.txt)
 * built the way pdfTeX writes such a file, made by fixtures/make-bitmap-font-exam.mjs (see its
 * header). Measured word accuracy on it: 100% (250 of 250 words, in order); the floor asserted here
 * is 97%. Zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { pageMark, PAGE_MARK_RE } from '../../electron/services/autofill/portal/course/course-source'
import { imagePageNumbers, pageFurnitureLines, pageOwnText, readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import {
  besideBundle,
  OCR_LIMITS,
  recognizePdfPages,
  shutdownTextRecognition,
  textRecognitionStats
} from '../../electron/services/autofill/portal/documents/text-recognition'
import { buildLongScan } from './scan-fixture'
import type { TestSuite } from './suites'

function fixtureDir(): string {
  const candidates = [
    join(__dirname, '..', 'scripts', 'tests', 'fixtures'), // bundle in apps/desktop/out/
    join(__dirname, 'fixtures'), // run from source
    join(process.cwd(), 'apps', 'desktop', 'scripts', 'tests', 'fixtures')
  ]
  const dir = candidates.find((d) => existsSync(join(d, 'scanned-reading.pdf')))
  if (!dir) throw new Error('fixtures/scanned-reading.pdf not found')
  return dir
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Word accuracy: words of the true text found, in order, in the recognised text (longest common
// subsequence of lower-cased words), over the true text's word count.
// ─────────────────────────────────────────────────────────────────────────────────────────────

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function wordsInOrder(truth: string[], got: string[]): number {
  const dp = new Array<number>(got.length + 1).fill(0)
  for (let i = 1; i <= truth.length; i++) {
    let prev = 0
    for (let j = 1; j <= got.length; j++) {
      const keep = dp[j]
      dp[j] = truth[i - 1] === got[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1])
      prev = keep
    }
  }
  return dp[got.length]
}

function flat(s: string): string {
  return s.replace(/\s+/g, ' ')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tiny PDFs built here: blank page pictures, and a plain text PDF
// ─────────────────────────────────────────────────────────────────────────────────────────────

type PdfObj = string | { dict: string; data: Buffer }

function writePdf(objects: PdfObj[]): Buffer {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let offset = chunks[0].length
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(offset)
    const body =
      typeof o === 'string'
        ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
        : Buffer.concat([
            Buffer.from(`${i + 1} 0 obj\n${o.dict} /Length ${o.data.length} >>\nstream\n`, 'latin1'),
            o.data,
            Buffer.from('\nendstream\nendobj\n', 'latin1')
          ])
    chunks.push(body)
    offset += body.length
  })
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
        offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      'latin1'
    )
  )
  return Buffer.concat(chunks)
}

/** Pages that each paint one full-page grey picture of a single level (255 = blank paper). */
function buildFlatPicturePdf(pages: number, level: number): Buffer {
  const w = 850
  const h = 1100
  const objects: PdfObj[] = ['<< /Type /Catalog /Pages 2 0 R >>', '']
  const kids: string[] = []
  objects.push({
    dict: `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
    data: deflateSync(Buffer.alloc(w * h, level))
  }) // object 3
  for (let p = 0; p < pages; p++) {
    objects.push({ dict: '<<', data: Buffer.from('q 612 0 0 792 0 0 cm /Im0 Do Q\n', 'latin1') })
    const contents = objects.length
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 3 0 R >> >> /Contents ${contents} 0 R >>`)
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`
  return writePdf(objects)
}

function buildTextPdf(lines: string[][]): Buffer {
  const esc = (s: string): string => '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')'
  const objects: PdfObj[] = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids: string[] = []
  for (const page of lines) {
    let content = 'BT /F1 10 Tf 13 TL 50 760 Td\n'
    for (const l of page) content += `${esc(l)} Tj T*\n`
    content += 'ET\n'
    objects.push({ dict: '<<', data: Buffer.from(content, 'latin1') })
    const contents = objects.length
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`)
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${lines.length} >>`
  return writePdf(objects)
}

/**
 * One page of text in an embedded Type 1 font whose /ToUnicode map gives U+FFFD for every code, so
 * its text layer reads as nothing and only the glyph outlines carry the text. The font is pdf.js's
 * own Times-compatible FoxitSerif, read from the installed package (never copied into the repo); a
 * BaseFont of Times-Roman with no /Widths takes Times' widths, which are FoxitSerif's.
 */
function buildUnmappedFontPdf(lines: string[]): Buffer {
  const esc = (s: string): string => '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')'
  const pfb = readFileSync(join(createRequire(__filename).resolve('pdfjs-dist/package.json'), '..', 'standard_fonts', 'FoxitSerif.pfb'))
  const hex = (c: number): string => c.toString(16).padStart(2, '0')
  const codes = Array.from({ length: 95 }, (_, i) => 32 + i)
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Unmapped def\n/CMapType 2 def\n' +
    '1 begincodespacerange\n<00> <ff>\nendcodespacerange\n' +
    `${codes.length} beginbfchar\n${codes.map((c) => `<${hex(c)}> <fffd>`).join('\n')}\nendbfchar\n` +
    'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n'
  let content = 'BT /F1 12 Tf 16 TL 72 720 Td\n'
  for (const l of lines) content += `${esc(l)} Tj T*\n`
  content += 'ET\n'
  return writePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    { dict: '<<', data: Buffer.from(content, 'latin1') },
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding /FontDescriptor 6 0 R /ToUnicode 8 0 R >>',
    '<< /Type /FontDescriptor /FontName /Times-Roman /Flags 34 /FontBBox [-168 -218 1000 898] /ItalicAngle 0 /Ascent 683 /Descent -217 /CapHeight 662 /StemV 84 /FontFile 7 0 R >>',
    { dict: `<< /Length1 ${pfb.length} /Length2 0 /Length3 0`, data: pfb },
    { dict: '<<', data: Buffer.from(cmap, 'latin1') }
  ])
}

/** Words of each true page found, in order, in the same page of `doc`, summed over the pages. */
function wordAccuracy(truthPages: string[], doc: { text: string }): { found: number; total: number } {
  const at = truthPages.map((_, i) => doc.text.indexOf(pageMark(i + 1)))
  let found = 0
  let total = 0
  truthPages.forEach((t, i) => {
    const truth = words(t)
    found += wordsInOrder(truth, words(doc.text.slice(at[i], at[i + 1]).replace(PAGE_MARK_RE, '')))
    total += truth.length
  })
  return { found, total }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The suite
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function run(step: (name: string) => void): Promise<void> {
  const dir = fixtureDir()
  const scan = readFileSync(join(dir, 'scanned-reading.pdf'))
  const truthPages = readFileSync(join(dir, 'scanned-reading.txt'), 'utf8').split(/^=== page ===$/m)
  assert.equal(truthPages.length, 4)

  step('where the engine\'s files are looked for in a packaged app')
  // In a packaged app the bundle sits inside the archive; a thread script and a WebAssembly file
  // are loaded from real files, kept outside it: that place is tried first
  const packed = join('/Applications', 'X.app', 'Contents', 'Resources', 'app.asar', 'out', 'main')
  const unpacked = join('/Applications', 'X.app', 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'main')
  assert.deepEqual(besideBundle(packed, 'tessdata'), [join(unpacked, 'tessdata'), join(packed, 'tessdata'), join(unpacked, '..', 'tessdata'), join(packed, '..', 'tessdata')])
  // In development there is no archive: the bundle's own folder, then its parent
  const dev = join('/repo', 'apps', 'desktop', 'out', 'main')
  assert.deepEqual(besideBundle(dev, 'tess', 'node_modules', 'tesseract.js'), [join(dev, 'tess', 'node_modules', 'tesseract.js'), join(dev, '..', 'tess', 'node_modules', 'tesseract.js')])
  // A folder that only starts with the archive's name is not the archive
  assert.deepEqual(besideBundle(join('/x', 'app.asar.old', 'main'), 'f'), [join('/x', 'app.asar.old', 'main', 'f'), join('/x', 'app.asar.old', 'f')])

  step('the fixture has no text layer beyond the scanner stamp')
  const docsBefore = textRecognitionStats().documents
  const layerOnly = await readDocument(scan, 'week4-reading.pdf', { recognizeText: false })
  assert.equal(layerOnly.quality, 'scanned', 'opt-out keeps today’s result')
  assert.equal(layerOnly.imagePages, 4)
  assert.equal(layerOnly.recognizedPages, undefined)
  assert.ok(!/Marrowby/.test(layerOnly.text), 'nothing of the prose is in the text layer')
  assert.equal(textRecognitionStats().documents, docsBefore, 'recognizeText: false never calls recognition')

  step('a scanned reading comes back as text')
  const before = textRecognitionStats()
  const t0 = Date.now()
  const doc = await readDocument(scan, 'week4-reading.pdf')
  const ms = Date.now() - t0
  assert.equal(doc.kind, 'pdf')
  assert.equal(doc.quality, 'text', `quality ${doc.quality}`)
  assert.equal(doc.pages, 4)
  assert.equal(doc.imagePages, 4)
  assert.equal(doc.recognizedPages, 4)
  assert.equal(textRecognitionStats().enginePages - before.enginePages, 4)
  assert.ok(ms < 60_000, `4 pages took ${ms} ms`)
  // Page layout kept: one mark per page, in order; the stamp of the text layer stays on page 1.
  const marks = [...doc.text.matchAll(new RegExp(PAGE_MARK_RE.source, 'gm'))].map((m) => Number(m[1]))
  assert.deepEqual(marks, [1, 2, 3, 4])
  const at = [1, 2, 3, 4].map((n) => doc.text.indexOf(pageMark(n)))
  const [p1, p2, p3, p4] = at.map((start, i) => doc.text.slice(start, i < 3 ? at[i + 1] : undefined))
  assert.match(p1, /Scanned for course reserves/)
  assert.ok(p1.indexOf('Scanned for course reserves') < p1.indexOf('Marrowby'), 'the text layer comes first on its page')
  // Distinctive phrases, one set per page (each page is a different picture format).
  for (const phrase of ['The Lamplighters of Marrowby Sound', 'sailed the northern passage', 'the winter of the long fog'])
    assert.ok(flat(p1).includes(phrase), `page 1 (JPEG) lost "${phrase}"`)
  for (const phrase of ['Keeping the Ledger', 'forty-two barrels of whale oil', 'polished the brass reflectors'])
    assert.ok(flat(p2).includes(phrase), `page 2 (1-bit picture) lost "${phrase}"`)
  for (const phrase of ['Questions for Discussion', 'the colour of the evening sky', 'modern weather report'])
    assert.ok(flat(p3).includes(phrase), `page 3 (sideways stencil mask, /Rotate 90) lost "${phrase}"`)
  for (const phrase of ['Further Reading', 'schooner manifest book', 'the smell of hot oil'])
    assert.ok(flat(p4).includes(phrase), `page 4 (CCITT G4, WebAssembly decoder) lost "${phrase}"`)
  // Word accuracy over the whole fixture.
  const { found, total } = wordAccuracy(truthPages, doc)
  const accuracy = found / total
  assert.ok(accuracy >= 0.93, `word accuracy ${(accuracy * 100).toFixed(1)}% (${found}/${total})`)

  step('a text layer no font could decode is read as pictures (a practice-exam PDF whose fonts have no Unicode map)')
  const noisy = buildLongScan(2, 'noisy-layer', { hiddenNoise: true })
  const noisyLayerOnly = await readDocument(noisy, 'exam.pdf', { recognizeText: false })
  assert.equal(noisyLayerOnly.quality, 'unreadable', 'the layer alone is glyph noise')
  assert.equal(noisyLayerOnly.text, '')
  const noisyDoc = await readDocument(noisy, 'exam.pdf')
  assert.equal(noisyDoc.quality, 'text', `quality ${noisyDoc.quality}`)
  assert.equal(noisyDoc.recognizedPages, 2)
  assert.ok(flat(noisyDoc.text).includes('The Lamplighters of Marrowby Sound'), 'page 1 comes from the picture')
  assert.ok(!/xqzt/.test(noisyDoc.text), 'the noise layer is not in the text')

  step('a PDF drawn in bitmap fonts is read as text (an old LaTeX export: Type 3 fonts mapped to U+FFFD)')
  const bitmapPdf = readFileSync(join(dir, 'bitmap-font-exam.pdf'))
  const bitmapTruth = readFileSync(join(dir, 'bitmap-font-exam.txt'), 'utf8')
    .split(/^=== page ===$/m)
    .map((p) => p.replace(/^# /gm, ''))
  const bitmapLayerOnly = await readDocument(bitmapPdf, 'midterm.pdf', { recognizeText: false })
  assert.equal(bitmapLayerOnly.quality, 'unreadable', 'the text layer alone is U+FFFD')
  assert.equal(bitmapLayerOnly.text, '')
  const bitmapDoc = await readDocument(bitmapPdf, 'midterm.pdf')
  assert.equal(bitmapDoc.quality, 'text', `quality ${bitmapDoc.quality}`)
  assert.equal(bitmapDoc.recognizedPages, 2)
  for (const phrase of ['Harbour Economics 2.10: Practice Midterm', 'nine shillings, while the second asks seven shillings', 'Tides and fishing boats (40 points)', 'keep its weekly catch steady'])
    assert.ok(flat(bitmapDoc.text).includes(phrase), `lost "${phrase}"`)
  const bitmapWords = wordAccuracy(bitmapTruth, bitmapDoc)
  assert.ok(bitmapWords.found / bitmapWords.total >= 0.97, `word accuracy ${((bitmapWords.found / bitmapWords.total) * 100).toFixed(1)}% (${bitmapWords.found}/${bitmapWords.total})`)

  step('text in an embedded font whose Unicode map names no letter is read from the glyph outlines')
  const unmapped = buildUnmappedFontPdf([
    'Problem Set 4: Prices on the Quayside',
    '1. The fish market opens at dawn and closes when the last boat is unloaded.',
    '2. A merchant buys twelve crates of herring at four pence each and sells',
    '   them in the market town for six pence. What is his profit on the load?',
    '3. On a foggy morning only half the fleet goes out. Show on a diagram what',
    '   happens to the price of herring, and say who is better off that day.'
  ])
  const unmappedLayerOnly = await readDocument(unmapped, 'problem-set.pdf', { recognizeText: false })
  assert.equal(unmappedLayerOnly.quality, 'unreadable', 'the text layer alone is U+FFFD')
  const unmappedDoc = await readDocument(unmapped, 'problem-set.pdf')
  assert.equal(unmappedDoc.quality, 'text', `quality ${unmappedDoc.quality}`)
  for (const phrase of ['Problem Set 4: Prices on the Quayside', 'twelve crates of herring at four pence each', 'only half the fleet goes out'])
    assert.ok(flat(unmappedDoc.text).includes(phrase), `lost "${phrase}"`)

  step('the engine is started once and reused')
  const startsBefore = textRecognitionStats().engineStarts
  const one = await recognizePdfPages(scan, [2], {})
  assert.ok(one && one.pagesRecognized === 1 && one.stoppedBy === undefined, JSON.stringify(one && { ...one, pageTexts: undefined }))
  assert.equal(one!.pagesTotal, 4)
  assert.equal(one!.pageTexts.length, 4)
  assert.equal(one!.pageTexts[0], '', 'pages not asked for stay empty')
  assert.match(flat(one!.pageTexts[1]), /forty-two barrels of whale oil/)
  assert.ok((one!.meanConfidence ?? 0) >= OCR_LIMITS.minPageConfidence, `confidence ${one!.meanConfidence}`)
  assert.equal(textRecognitionStats().engineStarts, startsBefore, 'no second engine start')

  step('the page limit stops it, saying so')
  const limited = await recognizePdfPages(scan, [1, 2, 3], { maxPages: 1 })
  assert.ok(limited)
  assert.equal(limited!.stoppedBy, 'pages')
  assert.equal(limited!.pagesRecognized, 1)
  assert.ok(limited!.pageTexts[0].includes('Marrowby'), 'the page done before the limit keeps its text')
  assert.equal(limited!.pageTexts[1], '')

  step('a scan stopped by the page limit is still text when what was read passes the checks')
  const savedMax = OCR_LIMITS.maxPages
  OCR_LIMITS.maxPages = 2
  let partial
  try {
    partial = await readDocument(scan, 'week4-reading.pdf')
  } finally {
    OCR_LIMITS.maxPages = savedMax
  }
  assert.equal(partial.quality, 'text')
  assert.equal(partial.recognizedPages, 2)
  assert.equal(partial.imagePages, 4, 'recognizedPages < imagePages tells the caller pages are missing')
  assert.match(flat(partial.text), /forty-two barrels of whale oil/)
  assert.ok(!/Further Reading/.test(partial.text), 'pages past the limit are not in the text')
  assert.deepEqual([...partial.text.matchAll(new RegExp(PAGE_MARK_RE.source, 'gm'))].map((m) => Number(m[1])), [1, 2, 3, 4])

  step('the time limit stops it mid-page, promptly')
  // A quarter of the time one page took on this computer, at most 250 ms: the limit falls inside
  // the first page however fast or slow this computer reads
  const shortBudgetMs = Math.max(1, Math.min(250, Math.floor(one!.ms / 4)))
  const tb = Date.now()
  const timed = await recognizePdfPages(scan, [1, 2, 3], { budgetMs: shortBudgetMs })
  const timedMs = Date.now() - tb
  assert.ok(timed)
  assert.equal(timed!.stoppedBy, 'time')
  assert.ok(timed!.pagesRecognized < 3)
  assert.ok(timedMs < shortBudgetMs + 3_000, `time limit of ${shortBudgetMs} ms returned after ${timedMs} ms`)

  step('a page whose picture is not made in its time stops it, and is not counted as read')
  // Fault it guards: a picture not made in its time was taken for a blank page, so on a loaded
  // computer a run with 250 ms of budget came back complete, its three pages read as blank
  const savedPageMs = OCR_LIMITS.pageMs
  const enginePagesBefore = textRecognitionStats().enginePages
  OCR_LIMITS.pageMs = 1 // no page picture is made in 1 ms
  let stuck
  try {
    stuck = await recognizePdfPages(scan, [1, 2, 3], {})
  } finally {
    OCR_LIMITS.pageMs = savedPageMs
  }
  assert.equal(stuck?.stoppedBy, 'time')
  assert.equal(stuck!.pagesRecognized, 0)
  assert.equal(textRecognitionStats().enginePages, enginePagesBefore, 'no page reached an engine')

  step('cancel between pages and mid-page')
  const between = new AbortController()
  const progress: Array<[number, number]> = []
  const c1 = await recognizePdfPages(scan, [1, 2, 3], {
    signal: between.signal,
    onPage: (done, of) => {
      progress.push([done, of])
      if (done === 1) between.abort()
    }
  })
  assert.ok(c1)
  assert.equal(c1!.stoppedBy, 'cancel')
  assert.equal(c1!.pagesRecognized, 1)
  assert.deepEqual(progress, [[1, 3]])
  const mid = new AbortController()
  let abortedAt = 0
  setTimeout(() => {
    abortedAt = Date.now()
    mid.abort()
  }, 120)
  const c2 = await recognizePdfPages(scan, [1, 2, 3], { signal: mid.signal })
  const lag = Date.now() - abortedAt
  assert.ok(c2)
  assert.equal(c2!.stoppedBy, 'cancel')
  assert.ok(abortedAt > 0 && lag < 1_500, `cancel took ${lag} ms to return`)
  const pre = new AbortController()
  pre.abort()
  const c3 = await recognizePdfPages(scan, [1], { signal: pre.signal })
  assert.equal(c3?.stoppedBy, 'cancel')
  assert.equal(c3?.pagesRecognized, 0)
  // readDocument under a cancel mid-recognition never throws and keeps today's answer.
  const rd = new AbortController()
  setTimeout(() => rd.abort(), 150)
  const cancelled = await readDocument(scan, 'week4-reading.pdf', { signal: rd.signal })
  assert.ok(['scanned', 'unreadable'].includes(cancelled.quality), `cancelled read quality ${cancelled.quality}`)

  step('after a cancel the engine starts again')
  const again = await recognizePdfPages(scan, [3], {})
  assert.ok(again && again.pagesRecognized === 1 && !again.stoppedBy)
  assert.match(flat(again!.pageTexts[2]), /Questions for Discussion/)

  step('a read stopped while its pictures are still being made leaves the next read whole')
  // Fault it guards (seen once in CI, after a read cut short by its time limit): the pictures a
  // stopped read had asked for ahead were still being made, and their deadline outlived the read
  // and stopped the page-picture thread under the next read, which came back with no page. Four
  // engines ask for eight 300 dpi pictures ahead; the read stops as it begins, so the thread is
  // still making them when their 300 ms deadline comes.
  const savedEngines = OCR_LIMITS.engines
  OCR_LIMITS.engines = 4
  try {
    const heavy = buildLongScan(8, 'stopped-ahead', { heavy: true })
    const stopAtStart = new AbortController()
    const stoppedAhead = await recognizePdfPages(heavy, [1, 2, 3, 4, 5, 6, 7, 8], {
      budgetMs: 300,
      signal: stopAtStart.signal,
      onStart: () => stopAtStart.abort()
    })
    assert.equal(stoppedAhead?.stoppedBy, 'cancel')
    const following = await recognizePdfPages(scan, [2], {})
    assert.ok(following && following.pagesRecognized === 1 && !following.stoppedBy, JSON.stringify(following && { ...following, pageTexts: undefined }))
    assert.match(flat(following!.pageTexts[1]), /forty-two barrels of whale oil/)
  } finally {
    OCR_LIMITS.engines = savedEngines
  }

  step('blank page pictures stay scanned and never reach the engine')
  const blankPages = textRecognitionStats().enginePages
  const blank = await readDocument(buildFlatPicturePdf(3, 255), 'blank-scan.pdf')
  assert.equal(blank.quality, 'scanned')
  assert.equal(blank.text, '')
  assert.equal(blank.recognizedPages, undefined)
  assert.equal(textRecognitionStats().enginePages, blankPages, 'a blank picture is not recognised')
  // A picture with ink but no text (solid grey-black) is recognised and judged: nothing readable.
  const dark = await readDocument(buildFlatPicturePdf(2, 40), 'dark-scan.pdf')
  assert.equal(dark.quality, 'scanned')
  assert.equal(dark.text, '')

  step('a normal text PDF is untouched and pays no recognition cost')
  const statsBefore = textRecognitionStats()
  const lines = [
    ['Week 4 reading guide', 'Read the chapter on harbour records before the seminar and note two entries that surprised you.'],
    ['Bring one question about how the ledgers were shared between families and how payment was decided.']
  ]
  const textPdf = buildTextPdf(lines)
  const tt = Date.now()
  const plain = await readDocument(textPdf, 'guide.pdf')
  const plainMs = Date.now() - tt
  assert.equal(plain.quality, 'text')
  assert.equal(plain.recognizedPages, undefined)
  assert.equal(plain.imagePages, 0)
  for (const l of lines.flat()) assert.ok(plain.text.includes(l), `text PDF lost "${l.slice(0, 30)}"`)
  assert.deepEqual(textRecognitionStats(), statsBefore, 'no recognition call for a text PDF')
  assert.ok(plainMs < 5_000, `text PDF took ${plainMs} ms`)

  step('bad input never throws')
  const junk = await recognizePdfPages(Buffer.from('%PDF-1.4\nnot really a pdf'), [1], {})
  assert.ok(junk === null || junk.pagesRecognized === 0)
  const none = await recognizePdfPages(scan, [], {})
  assert.ok(none && none.pagesRecognized === 0 && !none.stoppedBy)
  const outOfRange = await recognizePdfPages(scan, [0, 9, -1, 2.5], {})
  assert.ok(outOfRange && outOfRange.pagesRecognized === 0)

  step('a scan whose only text layer is a stamp on every page is still a scan')
  // Measured fault: a real reading carried the same two-line library stamp as text on each of its
  // 17 pages and nothing else; it was judged a text PDF and reached the model as 17 stamps.
  const stampA = 'Downloaded from the Harbour Archive on 11 Dec 2026 03:14 UTC'
  const stampB = 'All use subject to the terms. Page 1 of 4'
  const fold = (l: string, n: number): string => l.replace('03:14', `0${n + 3}:14`).replace('Page 1', `Page ${n + 1}`)
  const stampedTexts = [0, 1, 2, 3].map((n) => `${fold(stampA, n)}\n${fold(stampB, n)}`)
  const furniture = pageFurnitureLines(stampedTexts)
  assert.equal(furniture.size, 2, 'both stamp lines repeat once digits are folded')
  assert.deepEqual(imagePageNumbers(stampedTexts), [1, 2, 3, 4])
  assert.equal(pageOwnText(`Chapter Four\n${stampedTexts[1]}`, furniture), 'Chapter Four')
  // Fewer than three pages with text: nothing is called furniture
  assert.equal(pageFurnitureLines(stampedTexts.slice(0, 2)).size, 0)
  // A line on one page in four is not furniture; pages of running text stay text pages
  const topics = ['the harbour ledger', 'whale oil prices', 'the keeper and his family', 'storms of the long winter']
  const prosePages = topics.map((t) => `Running head\n${`This page of the chapter is about ${t}. `.repeat(8)}`)
  assert.deepEqual([...pageFurnitureLines(prosePages)], ['Running head'])
  assert.deepEqual(imagePageNumbers(prosePages), [])
  // Pages that are copies of each other are content, not furniture
  const copy = Array.from({ length: 30 }, (_, i) => `Question ${i + 1}: explain the tide table entry in your own words.`).join('\n')
  assert.equal(pageOwnText(copy, pageFurnitureLines([copy, copy, copy])), copy)
  assert.deepEqual(imagePageNumbers([copy, copy, copy]), [])

  const stamped = readFileSync(join(fixtureDir(), 'stamped-scan.pdf'))
  const stampedOff = await readDocument(stamped, 'stamped.pdf', { recognizeText: false })
  assert.equal(stampedOff.quality, 'text', 'with recognition off it is what its text layer says, as before')
  assert.equal(stampedOff.imagePages, 4, 'all four pages are pictures once the stamp is set aside')
  assert.ok(!/Marrowby Sound$/m.test(stampedOff.text) && !/Keeping the Ledger/.test(stampedOff.text))
  const stampedDoc = await readDocument(stamped, 'stamped.pdf')
  assert.equal(stampedDoc.quality, 'text')
  assert.equal(stampedDoc.recognizedPages, 4)
  for (const phrase of ['The Lamplighters of Marrowby Sound', 'Keeping the Ledger', 'Questions for Discussion', 'Further Reading'])
    assert.ok(flat(stampedDoc.text).includes(phrase), `stamped scan lost "${phrase}"`)
  assert.equal(stampedDoc.text.split('Marrowby Sound Archive reading room').length - 1, 1, 'the stamp is kept once, not on every page')

  step('repeated lines in an ordinary text PDF change nothing')
  const sBefore = textRecognitionStats()
  const worksheet = ['Tide Table Worksheet', 'Name: ____________   Date: ____________']
  const sheets = await readDocument(buildTextPdf([worksheet, worksheet, worksheet]), 'worksheet.pdf')
  const sheetsOff = await readDocument(buildTextPdf([worksheet, worksheet, worksheet]), 'worksheet.pdf', { recognizeText: false })
  assert.equal(sheets.quality, sheetsOff.quality)
  assert.equal(sheets.text, sheetsOff.text)
  assert.ok(sheets.text.includes('Tide Table Worksheet'), 'three copies of a short page keep their text')
  assert.equal(sheets.recognizedPages, undefined)
  assert.equal(textRecognitionStats().enginePages, sBefore.enginePages, 'no page of a text PDF reaches the engine')

  step('saved results: off by default, reused when a folder is named, never for a run cut short')
  assert.equal(process.env.AUTOFILL_OCR_CACHE_DIR, undefined, 'no saved-results folder in tests by default')
  const cacheDir = mkdtempSync(join(tmpdir(), 'af-ocr-cache-'))
  process.env.AUTOFILL_OCR_CACHE_DIR = cacheDir
  try {
    const s0 = textRecognitionStats()
    const first = await recognizePdfPages(scan, [2], {})
    assert.ok(first && first.pagesRecognized === 1 && !first.stoppedBy)
    assert.equal(textRecognitionStats().enginePages - s0.enginePages, 1)
    assert.equal(readdirSync(cacheDir).filter((f) => f.endsWith('.json')).length, 1)
    const second = await recognizePdfPages(scan, [2], {})
    assert.deepEqual(second!.pageTexts, first!.pageTexts, 'the saved text is what recognition gave')
    assert.equal(textRecognitionStats().enginePages - s0.enginePages, 1, 'no page recognised twice')
    assert.equal(textRecognitionStats().savedHits - s0.savedHits, 1)
    // Other pages of the same file are a different result
    const other = await recognizePdfPages(scan, [3], {})
    assert.match(flat(other!.pageTexts[2]), /Questions for Discussion/)
    assert.equal(textRecognitionStats().enginePages - s0.enginePages, 2)
    // A run stopped by the clock is not saved
    const cut = await recognizePdfPages(scan, [1, 2, 3, 4], { budgetMs: shortBudgetMs })
    assert.equal(cut?.stoppedBy, 'time')
    assert.equal(readdirSync(cacheDir).filter((f) => f.endsWith('.json')).length, 2)
    // A damaged saved file is ignored and done again
    const file = join(cacheDir, readdirSync(cacheDir).filter((f) => f.endsWith('.json'))[0])
    writeFileSync(file, '{not json')
    const redo = await recognizePdfPages(scan, [2], {})
    const redo3 = await recognizePdfPages(scan, [3], {})
    const brief = (r: typeof redo): string => JSON.stringify(r && { ...r, pageTexts: undefined })
    assert.ok(redo && redo.pagesRecognized === 1 && redo3 && redo3.pagesRecognized === 1, `page 2 ${brief(redo)}, page 3 ${brief(redo3)}`)
  } finally {
    delete process.env.AUTOFILL_OCR_CACHE_DIR
    rmSync(cacheDir, { recursive: true, force: true })
  }

  step('shutdown is clean and repeatable')
  await shutdownTextRecognition()
  await shutdownTextRecognition()
  const afterShutdown = await recognizePdfPages(scan, [2], {})
  assert.ok(afterShutdown && afterShutdown.pagesRecognized === 1, 'usable again after a shutdown')
  await shutdownTextRecognition()
}

export const suite: TestSuite = {
  name: 'text recognition of scanned PDFs',
  run: async (ctx) => {
    try {
      await run(ctx.step ?? (() => {}))
    } finally {
      await shutdownTextRecognition()
    }
  }
}
