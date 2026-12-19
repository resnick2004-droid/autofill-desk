/**
 * The whole-document reader (portal/documents/document-reader.ts). Measured fault it fixes: the old hand-written
 * reader cut every document at 35,000 characters and, for a third of one course's real text PDFs,
 * returned under 10% of the text a standard PDF library returns. Every PDF, DOCX, PPTX and HTML file
 * here is built in this file (no fixtures, no PDF-writing dependency); zero network, zero model calls.
 */
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { PAGE_MARK_RE, pageMark } from '../../electron/services/autofill/portal/course/course-source'
import {
  IMAGE_PAGE_MAX_CHARS,
  joinHyphenatedLineEnds,
  readDocument,
  rebuildPageText
} from '../../electron/services/autofill/portal/documents/document-reader'
import { extractTextFromBuffer } from '../../electron/services/autofill/portal/documents/document-extractor'
import type { TestSuite } from './suites'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A tiny PDF writer (test-only)
// ─────────────────────────────────────────────────────────────────────────────────────────────

type PdfObj = string | { dict: string; stream: Buffer }

function pdfString(s: string): string {
  return '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')'
}

/** Serialises objects 1..n (object 1 must be the catalog) with a correct xref table. */
function writePdf(objects: PdfObj[], opts: { trailerExtra?: string } = {}): Buffer {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let offset = chunks[0].length
  const offsets: number[] = []
  objects.forEach((obj, i) => {
    offsets.push(offset)
    let body: Buffer
    if (typeof obj === 'string') {
      body = Buffer.from(`${i + 1} 0 obj\n${obj}\nendobj\n`, 'latin1')
    } else {
      const dict = obj.dict.replace(/>>\s*$/, ` /Length ${obj.stream.length} >>`)
      body = Buffer.concat([
        Buffer.from(`${i + 1} 0 obj\n${dict}\nstream\n`, 'latin1'),
        obj.stream,
        Buffer.from('\nendstream\nendobj\n', 'latin1')
      ])
    }
    chunks.push(body)
    offset += body.length
  })
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${opts.trailerExtra || ''}>>\nstartxref\n${offset}\n%%EOF\n`
  chunks.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(chunks)
}

function streamObj(content: string | Buffer, compress: boolean, dict = '<< >>'): PdfObj {
  const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')
  if (!compress) return { dict, stream: raw }
  return { dict: dict.replace(/>>\s*$/, ' /Filter /FlateDecode >>'), stream: deflateSync(raw) }
}

interface PageSpec {
  /** Paragraphs of lines; a larger vertical gap is left between paragraphs. */
  paragraphs?: string[][]
  /** Paint a full-page image (a scanned page). */
  image?: boolean
}

/** A PDF of Helvetica text pages and/or image-only pages. */
function buildPdf(pages: PageSpec[], compress = true): Buffer {
  // 1 catalog, 2 pages, 3 font, 4 image, then per page: page object + content stream.
  const objects: PdfObj[] = []
  const kids: string[] = []
  pages.forEach((_, i) => kids.push(`${5 + i * 2} 0 R`))
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  objects.push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const pixels = Buffer.alloc(16 * 16)
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37) & 0xff
  objects.push(streamObj(pixels, compress, '<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 8 >>'))
  pages.forEach((p, i) => {
    let content = ''
    if (p.image) content += 'q 468 0 0 648 72 72 cm /Im1 Do Q\n'
    if (p.paragraphs?.length) {
      content += 'BT /F1 10 Tf 13 TL 50 760 Td\n'
      p.paragraphs.forEach((para, pi) => {
        if (pi > 0) content += '0 -13 Td\n' // an extra empty line step between paragraphs
        for (const line of para) content += `${pdfString(line)} Tj T*\n`
      })
      content += 'ET\n'
    }
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`
    )
    objects.push(streamObj(content, compress))
  })
  return writePdf(objects)
}

/**
 * Two subset fonts whose ToUnicode maps both start at code 1 — what PDF producers write for every
 * embedded subset font. A reader that merges the maps into one decodes one font with the other's map.
 */
function buildTwoSubsetFontPdf(lines: Array<{ font: 1 | 2; text: string }>): Buffer {
  const alphabets: Record<1 | 2, string[]> = { 1: [], 2: [] }
  for (const l of lines) for (const ch of l.text) if (!alphabets[l.font].includes(ch)) alphabets[l.font].push(ch)
  const hex4 = (n: number): string => n.toString(16).toUpperCase().padStart(4, '0')
  const toUnicode = (alpha: string[]): string =>
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def /CMapType 2 def\n' +
    '1 begincodespacerange <0000> <FFFF> endcodespacerange\n' +
    `${alpha.length} beginbfchar\n` +
    alpha.map((ch, i) => `<${hex4(i + 1)}> <${hex4(ch.charCodeAt(0))}>`).join('\n') +
    '\nendbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end\n'
  const encode = (font: 1 | 2, text: string): string => '<' + [...text].map((ch) => hex4(alphabets[font].indexOf(ch) + 1)).join('') + '>'
  let content = 'BT 13 TL 50 760 Td\n'
  for (const l of lines) content += `/F${l.font} 10 Tf ${encode(l.font, l.text)} Tj T*\n`
  content += 'ET\n'
  const objects: PdfObj[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R >> >> /Contents 4 0 R >>',
    streamObj(content, true),
    '<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+SerifA /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+SerifA /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>',
    streamObj(toUnicode(alphabets[1]), true),
    '<< /Type /Font /Subtype /Type0 /BaseFont /BBBBBB+SansB /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 10 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /BBBBBB+SansB /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>',
    streamObj(toUnicode(alphabets[2]), true)
  ]
  return writePdf(objects)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A tiny ZIP writer for DOCX / PPTX (stored entries)
// ─────────────────────────────────────────────────────────────────────────────────────────────

function buildZip(files: Array<[string, string]>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, data)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function buildDocx(paragraphs: string[]): Buffer {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(p)}</w:t></w:r></w:p>`).join('')
  return buildZip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`]
  ])
}

function buildPptx(slides: string[][]): Buffer {
  return buildZip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ...slides.map((paras, i): [string, string] => [
      `ppt/slides/slide${i + 1}.xml`,
      `<?xml version="1.0"?><p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>${paras
        .map((t) => `<p:sp><p:txBody><a:p><a:r><a:t>${xmlEscape(t)}</a:t></a:r></a:p></p:txBody></p:sp>`)
        .join('')}</p:spTree></p:cSld></p:sld>`
    ])
  ])
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────────────────────

const WORDS = 'the river delta carries sediment from upland farms toward a shallow coastal shelf where tides sort grains by size and season'.split(' ')

/** A readable English line (~90 chars) with a unique tag. */
function proseLine(tag: string, k: number): string {
  const words: string[] = []
  for (let i = 0; i < 13; i++) words.push(WORDS[(k * 7 + i * 3) % WORDS.length])
  return `${tag} ${words.join(' ')}.`
}

function pageMarksIn(text: string): number[] {
  return [...text.matchAll(new RegExp(PAGE_MARK_RE.source, 'gm'))].map((m) => Number(m[1]))
}

async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = Date.now()
  const value = await fn()
  return { value, ms: Date.now() - t0 }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Cases
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function pdfCases(step: (name: string) => void): Promise<void> {
  step('3-page compressed text PDF')
  const sentences = [
    'Photosynthesis converts light energy into chemical energy stored in glucose.',
    'The Calvin cycle fixes carbon dioxide using ATP and NADPH from the light reactions.',
    'Stomata regulate gas exchange and water loss through transpiration in leaves.'
  ]
  const three = buildPdf(
    sentences.map((s, i) => ({ paragraphs: [[`Chapter ${i + 1}`], [s, proseLine(`p${i + 1}`, i)]] })),
    true
  )
  const r3 = await readDocument(three, 'reading.pdf')
  assert.equal(r3.kind, 'pdf')
  assert.equal(r3.quality, 'text', `3-page PDF quality ${r3.quality}`)
  assert.equal(r3.pages, 3)
  assert.equal(r3.imagePages, 0)
  assert.equal(r3.byteLength, three.length)
  for (const s of sentences) assert.ok(r3.text.includes(s), `3-page PDF lost a sentence: ${s.slice(0, 30)}`)
  assert.deepEqual(pageMarksIn(r3.text), [1, 2, 3], 'one page mark per page, in order')
  assert.ok(r3.text.startsWith(pageMark(1)), 'text starts with the first page mark')
  // Page 2's sentence sits between mark 2 and mark 3.
  const at2 = r3.text.indexOf(pageMark(2))
  const at3 = r3.text.indexOf(pageMark(3))
  const s2 = r3.text.indexOf(sentences[1])
  assert.ok(at2 < s2 && s2 < at3, 'page text is under its own page mark')
  // Lines rebuilt, paragraph break kept between the heading and the body.
  assert.match(r3.text, /\[\[page 1\]\]\nChapter 1\n\nPhotosynthesis converts/)
  // The same bytes without a name: detected by magic bytes.
  assert.equal((await readDocument(three, '')).kind, 'pdf')

  step('long PDF (> 35,000 characters) is not cut')
  const longPages: PageSpec[] = []
  const expectedTags: string[] = []
  for (let p = 0; p < 12; p++) {
    const lines: string[] = []
    for (let l = 0; l < 50; l++) {
      const tag = `L${p}x${l}`
      expectedTags.push(tag)
      lines.push(proseLine(tag, p * 50 + l))
    }
    longPages.push({ paragraphs: [lines] })
  }
  const longPdf = buildPdf(longPages, true)
  const rl = await readDocument(longPdf, 'application/pdf')
  assert.equal(rl.quality, 'text')
  assert.equal(rl.pages, 12)
  assert.ok(rl.text.length > 45_000, `long PDF text was cut: ${rl.text.length} chars`)
  for (const tag of expectedTags) assert.ok(rl.text.includes(`${tag} `), `long PDF lost line ${tag}`)
  assert.ok(rl.text.includes(longPages[11].paragraphs![0][49]), 'the very last line arrives whole')

  step('image-only PDF is scanned')
  const scan = buildPdf([{ image: true }, { image: true }, { image: true }, { image: true }])
  const rs = await readDocument(scan, 'scan.pdf')
  assert.equal(rs.quality, 'scanned')
  assert.equal(rs.pages, 4)
  assert.equal(rs.imagePages, 4)
  assert.equal(rs.text, '', 'no text layer → empty text')

  step('scan with a text cover page is still scanned, text layer kept')
  const coverScan = buildPdf([
    { paragraphs: [['This material may be protected by copyright law (Title 17 U.S. Code).', 'Course reserves: chapter scan for week 4.']] },
    { image: true },
    { image: true },
    { image: true }
  ])
  const rc = await readDocument(coverScan, 'scan.pdf')
  assert.equal(rc.quality, 'scanned')
  assert.equal(rc.imagePages, 3)
  assert.match(rc.text, /protected by copyright law/)

  step('mostly text with one figure-only page is text')
  const mixed = buildPdf([
    { paragraphs: [[proseLine('m1', 1), proseLine('m1b', 2)]] },
    { image: true, paragraphs: [['Figure 2']] },
    { paragraphs: [[proseLine('m3', 3), proseLine('m3b', 4)]] },
    { paragraphs: [[proseLine('m4', 5), proseLine('m4b', 6)]] }
  ])
  const rm = await readDocument(mixed, 'mixed.pdf')
  assert.equal(rm.quality, 'text')
  assert.equal(rm.pages, 4)
  assert.equal(rm.imagePages, 1, `"Figure 2" (${'Figure 2'.length} < ${IMAGE_PAGE_MAX_CHARS} chars) is an image page`)
  assert.deepEqual(pageMarksIn(rm.text), [1, 2, 3, 4])
  assert.match(rm.text, /\[\[page 2\]\]\nFigure 2\n/)

  step('damaged, truncated, password and empty files never throw')
  const garbage = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 131 + 7) & 0xff))])
  const rg = await timed(() => readDocument(garbage, 'broken.pdf'))
  assert.equal(rg.value.quality, 'unreadable')
  assert.equal(rg.value.kind, 'pdf')
  assert.equal(rg.value.text, '')
  assert.ok(rg.ms < 10_000, `damaged PDF took ${rg.ms} ms`)
  const truncated = three.subarray(0, Math.floor(three.length * 0.6))
  const rt = await readDocument(truncated, 'cut.pdf')
  assert.ok(['text', 'unreadable', 'scanned'].includes(rt.quality), `truncated PDF quality ${rt.quality}`)
  // A file that needs a password (an /Encrypt dictionary no empty password opens).
  const locked = writePdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
      `<< /Filter /Standard /V 1 /R 2 /P -44 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`
    ],
    { trailerExtra: `/Encrypt 4 0 R /ID [<${'01'.repeat(16)}> <${'01'.repeat(16)}>] ` }
  )
  const rp = await timed(() => readDocument(locked, 'locked.pdf'))
  assert.equal(rp.value.quality, 'unreadable', `password PDF quality ${rp.value.quality}`)
  assert.ok(rp.ms < 10_000)
  const re = await readDocument(Buffer.alloc(0), 'empty.pdf')
  assert.deepEqual([re.quality, re.kind, re.byteLength, re.text], ['empty', 'pdf', 0, ''])
  const zeroPages = writePdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>'])
  const rz = await readDocument(zeroPages, 'nothing.pdf')
  assert.ok(rz.quality === 'empty' || rz.quality === 'unreadable', `zero-page PDF quality ${rz.quality}`)
  // An HTML error page saved under a .pdf name is read as what it is.
  const fake = Buffer.from('<!doctype html><html><body><p>Sign in to continue</p></body></html>')
  const rf = await readDocument(fake, 'reading.pdf')
  assert.equal(rf.kind, 'html')

  step('abort stops a read')
  const ac = new AbortController()
  ac.abort()
  const ra = await timed(() => readDocument(longPdf, 'x.pdf', { signal: ac.signal }))
  assert.equal(ra.value.quality, 'unreadable')
  assert.ok(ra.ms < 2_000)

  step('fault fixed: two subset fonts with overlapping ToUnicode codes')
  const fontLines: Array<{ font: 1 | 2; text: string }> = [
    { font: 1, text: 'Mitochondria produce most of the cell energy supply.' },
    { font: 2, text: 'Ribosomes translate messenger RNA into proteins.' },
    { font: 1, text: 'Cell membranes control what enters and leaves.' }
  ]
  const twoFonts = buildTwoSubsetFontPdf(fontLines)
  const rn = await readDocument(twoFonts, 'cells.pdf')
  assert.equal(rn.quality, 'text')
  for (const l of fontLines) assert.ok(rn.text.includes(l.text), `new reader lost: ${l.text}`)
  // The old reader merges every ToUnicode map into one, so at least one font decodes wrongly.
  const old = extractTextFromBuffer(twoFonts, 'cells.pdf')
  const oldRight = fontLines.filter((l) => old.includes(l.text)).length
  assert.ok(oldRight < fontLines.length, 'documents the old fault: the old reader mis-decodes one of the subset fonts')

  step('CJK font without a ToUnicode map reads through the bundled CMaps')
  // An Adobe-Japan1 CID font (no embedded font, no ToUnicode): pdf.js needs the Adobe-Japan1-UCS2
  // CMap file to turn CIDs into text. CIDs 1-95 of Adobe-Japan1 are ASCII (CID = code - 31).
  const cids = (s: string): string => '<' + [...s].map((ch) => (ch.charCodeAt(0) - 31).toString(16).toUpperCase().padStart(4, '0')).join('') + '>'
  const japan1 = writePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    streamObj(`BT /F1 12 Tf 50 700 Td ${cids('Kanji reading list for week 3')} Tj ET`, true),
    '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /Identity-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /DW 500 >>'
  ])
  const rj = await readDocument(japan1, 'jp.pdf')
  assert.match(rj.text, /Kanji reading list for week 3/, `Japan1 CMap text: ${JSON.stringify(rj.text.slice(0, 80))}`)

  step('large PDF: 600 pages read whole')
  const bigPages: PageSpec[] = []
  for (let p = 0; p < 600; p++) {
    const lines: string[] = []
    for (let l = 0; l < 40; l++) lines.push(proseLine(`B${p}y${l}`, p + l))
    bigPages.push({ paragraphs: [lines.slice(0, 20), lines.slice(20)] })
  }
  const big = buildPdf(bigPages, true)
  const rb = await timed(() => readDocument(big, 'textbook.pdf'))
  assert.equal(rb.value.quality, 'text')
  assert.equal(rb.value.pages, 600)
  assert.equal(pageMarksIn(rb.value.text).length, 600)
  assert.ok(rb.value.text.includes('B599y39 '), 'last line of page 600 arrives')
  console.log(`    600-page PDF (${(big.length / 1e6).toFixed(1)} MB, ${rb.value.text.length} chars) read in ${rb.ms} ms`)

  step('abort mid-read returns promptly')
  const ac2 = new AbortController()
  const pending = timed(() => readDocument(big, 'textbook.pdf', { signal: ac2.signal }))
  setTimeout(() => ac2.abort(), 30)
  const rmid = await pending
  assert.equal(rmid.value.quality, 'unreadable')
  assert.ok(rmid.ms < rb.ms + 1_000, `abort took ${rmid.ms} ms`)
}

function lineRebuildCases(): void {
  const item = (str: string, x: number, y: number, width: number, size = 10) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size })
  // Items split mid-line with a gap → a space; touching items → no space; a lower baseline → new line.
  const text = rebuildPageText([
    item('Hello', 50, 700, 25),
    item('world', 80, 700, 25),
    item('wide', 50, 687, 20),
    item('spread', 70, 687, 30),
    item('Next paragraph', 50, 650, 70)
  ])
  assert.equal(text, 'Hello world\nwidespread\n\nNext paragraph')
  // A superscript slightly above the baseline stays on its line.
  assert.equal(rebuildPageText([item('E = mc', 50, 700, 30), item('2', 80, 704, 3, 6), item(' holds', 83, 700, 30)]), 'E = mc2 holds')
  // Two columns written column by column stay in that order (not interleaved by height).
  const cols = rebuildPageText([
    item('Left one', 50, 700, 40),
    item('Left two', 50, 687, 40),
    item('Right one', 320, 700, 45),
    item('Right two', 320, 687, 45)
  ])
  assert.equal(cols, 'Left one\nLeft two\n\nRight one\nRight two')

  // Hyphenation: joined only when the document shows the unbroken word or the compound.
  assert.equal(joinHyphenatedLineEnds('the infor-\nmation age; information wants'), 'the information age; information wants')
  assert.equal(joinHyphenatedLineEnds('a well-\nknown fact; a well-known one'), 'a well-known fact; a well-known one')
  assert.equal(joinHyphenatedLineEnds('a self-\ndriving car'), 'a self-\ndriving car', 'unknown words are left as they are')
  assert.equal(joinHyphenatedLineEnds('sedi\u00ad\nment'), 'sediment', 'soft hyphens always join')
  assert.equal(joinHyphenatedLineEnds('Part A-\nPart B'), 'Part A-\nPart B')
}

async function officeAndHtmlCases(): Promise<void> {
  // DOCX over 35,000 characters, uncut.
  const paras: string[] = []
  for (let i = 0; i < 500; i++) paras.push(proseLine(`D${i}`, i))
  const docx = buildDocx(paras)
  const rd = await readDocument(docx, 'paper.docx')
  assert.equal(rd.kind, 'docx')
  assert.equal(rd.quality, 'text')
  assert.ok(rd.text.length > 40_000, `docx cut: ${rd.text.length}`)
  assert.ok(rd.text.includes(paras[499]), 'last DOCX paragraph arrives')
  assert.equal((await readDocument(docx, '')).kind, 'docx', 'DOCX detected from its entries')
  // The old extractor keeps its cap exactly.
  const oldDocx = extractTextFromBuffer(docx, 'paper.docx')
  assert.ok(oldDocx.length <= 35_000 && oldDocx.length > 34_800, `old DOCX path still capped at 35,000 (${oldDocx.length})`)
  assert.ok(rd.text.startsWith(oldDocx), 'same text as the old path up to its cap')

  // PPTX: a page mark per slide; a slide with no text counts as an image page.
  const pptx = buildPptx([['Week 5: Ocean Currents', 'Gyres and boundary currents'], [], ['Thermohaline circulation moves heat']])
  const rp = await readDocument(pptx, 'deck.pptx')
  assert.equal(rp.kind, 'pptx')
  assert.equal(rp.quality, 'text')
  assert.equal(rp.pages, 3)
  assert.equal(rp.imagePages, 1)
  assert.deepEqual(pageMarksIn(rp.text), [1, 3])
  assert.match(rp.text, /^\[\[page 1\]\]\nWeek 5: Ocean Currents\nGyres and boundary currents\n\n\[\[page 3\]\]\nThermohaline/)

  // HTML over 35,000 characters, uncut, with links made absolute.
  const body = paras.map((p) => `<p>${xmlEscape(p)}</p>`).join('\n')
  const html = `<!doctype html><html><head><title>Week 5</title><script>var secret = "x"</script></head><body>
    <a href="/d2l/le/content/1/viewContent/2/View">Syllabus <b>PDF</b></a>
    <a href="readings/ch4.pdf">Chapter 4</a>
    <a href="https://docs.google.com/document/d/abc/edit?usp=sharing">Rubric</a>
    <a href="javascript:void(0)">Expand</a> <a href="mailto:prof@example.edu">Email</a> <a href="">Empty</a> <a href="#">Top</a>
    <a href="page?a=1&amp;b=2"><img alt="Diagram"></a>
    ${body}</body></html>`
  const rh = await readDocument(Buffer.from(html), 'text/html; charset=utf-8', { baseUrl: 'https://lms.example.edu/course/101/week5/index.html' })
  assert.equal(rh.kind, 'html')
  assert.equal(rh.quality, 'text')
  assert.ok(rh.text.length > 40_000, `html cut: ${rh.text.length}`)
  assert.ok(rh.text.includes(paras[499]))
  assert.ok(!rh.text.includes('secret'), 'scripts are not text')
  assert.deepEqual(rh.links, [
    { text: 'Syllabus PDF', href: 'https://lms.example.edu/d2l/le/content/1/viewContent/2/View' },
    { text: 'Chapter 4', href: 'https://lms.example.edu/course/101/week5/readings/ch4.pdf' },
    { text: 'Rubric', href: 'https://docs.google.com/document/d/abc/edit?usp=sharing' },
    { text: 'Diagram', href: 'https://lms.example.edu/course/101/week5/page?a=1&b=2' }
  ])
  const oldHtml = extractTextFromBuffer(Buffer.from(html), 'text/html')
  assert.ok(oldHtml.length <= 35_000 && oldHtml.length > 34_800, `old HTML path still capped at 35,000 (${oldHtml.length})`)
  assert.ok(rh.text.startsWith(oldHtml), 'same text as the old path up to its cap')

  // Plain text, uncut; the old path keeps its cap.
  const plain = Buffer.from(paras.join('\n'))
  const rt = await readDocument(plain, 'notes.txt')
  assert.equal(rt.kind, 'text')
  assert.equal(rt.quality, 'text')
  assert.equal(rt.text, paras.join('\n'))
  assert.equal(
    extractTextFromBuffer(plain, 'text/plain'),
    plain.toString('utf8').slice(0, 35_000).trimEnd(),
    'old text path still cuts at exactly 35,000 characters'
  )

  // Media by magic bytes, by name, by mime.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)])
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(64, 2)])
  for (const [bytes, hint] of [
    [png, 'figure'],
    [mp4, ''],
    [Buffer.alloc(200, 7), 'lecture-03.mp3'],
    [Buffer.alloc(200, 7), 'video/mp4'],
    [Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000rest'), 'download']
  ] as Array<[Buffer, string]>) {
    const r = await readDocument(bytes, hint)
    assert.equal(r.quality, 'media', `media: ${hint || 'magic bytes'}`)
    assert.equal(r.text, '')
    assert.equal(r.byteLength, bytes.length)
  }

  // Unknown binary → unreadable; glyph noise → unreadable.
  const bin = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 97) & 0xff))
  assert.equal((await readDocument(bin, 'data.bin')).quality, 'unreadable')
  const noise = Array.from({ length: 400 }, (_, i) => 'xqzt' + 'bcdfghjklmnp'[i % 12] + 'wv#%').join(' ')
  const rn = await readDocument(Buffer.from(noise), 'notes.txt')
  assert.equal(rn.quality, 'unreadable')
  assert.equal(rn.text, '')
  const pua = Array.from({ length: 300 }, (_, i) => String.fromCharCode(0xe000 + (i % 50))).join('')
  assert.equal((await readDocument(Buffer.from(pua), 'x.txt')).quality, 'unreadable')
}

export const suite: TestSuite = {
  name: 'document reader (whole text, pdf.js, quality)',
  run: async (ctx) => {
    const step = ctx.step || (() => {})
    step('line rebuild')
    lineRebuildCases()
    step('office, html, text, media')
    await officeAndHtmlCases()
    await pdfCases(step)
  }
}
