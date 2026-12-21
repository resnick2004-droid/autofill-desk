/**
 * Makes `bitmap-font-exam.pdf`, the practice exam drawn in bitmap fonts used by
 * scripts/tests/text-recognition.test.ts.
 *
 * How the fixture was made (2026-12-21, macOS 15, Node 22):
 *   node apps/desktop/scripts/tests/fixtures/make-bitmap-font-exam.mjs
 * The exam is invented for this test (bitmap-font-exam.txt, pages split at "=== page ===", a
 * paragraph starting "# " set in bold); nothing comes from a real course or person. It is built the
 * way pdfTeX writes a LaTeX document whose fonts are bitmaps (checked against a 2011 university exam
 * built that way, which the reader returned as unreadable):
 *   - each font is a Type 3 font with one drawing per glyph: `d1`, then the glyph's bitmap as a
 *     1-bit inline image mask (`BI /W /H /IM true /BPC 1 /D [1 0] ID … EI`), 600 dpi, uncompressed
 *     inside a compressed stream; glyph units are those pixels (FontMatrix 0.12 / size);
 *   - glyphs are named /aNN in an /Encoding /Differences array, and the /ToUnicode map gives U+FFFD
 *     for every glyph, as an accessibility tool that could not name them leaves it: the text layer
 *     reads as nothing but U+FFFD;
 *   - words are placed with TJ arrays whose numbers make the gaps; no space glyph is drawn;
 *   - one font per size: an 11 pt regular and a 12 pt bold.
 * The glyph bitmaps are drawn with @napi-rs/canvas (the optional canvas package pdf.js itself
 * installs; used here only, never by the app) in the Georgia font. Pictures of text are kept, never
 * the font file.
 */
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const outPath = join(here, 'bitmap-font-exam.pdf')
const pages = readFileSync(join(here, 'bitmap-font-exam.txt'), 'utf8')
  .split(/^=== page ===$/m)
  .map((p) =>
    p
      .trim()
      .split(/\n\s*\n/)
      .map((para) => ({ bold: para.startsWith('# '), text: para.replace(/^# /, '').replace(/\s+/g, ' ').trim() }))
  )

GlobalFonts.registerFromPath('/System/Library/Fonts/Supplemental/Georgia.ttf', 'ExamSerif')
GlobalFonts.registerFromPath('/System/Library/Fonts/Supplemental/Georgia Bold.ttf', 'ExamSerifBold')

const DPI = 600
const PT_PER_PX = 72 / DPI

/** A bitmap font at one size: each glyph's advance (pixels), box and 1-bit rows (1 = ink). */
function makeFont(family, size, chars) {
  const em = (size * DPI) / 72
  const pad = Math.ceil(em)
  const glyphs = new Map()
  for (const ch of chars) {
    const canvas = createCanvas(Math.ceil(em * 3), Math.ceil(em * 2.5))
    const ctx = canvas.getContext('2d')
    ctx.font = `${em}px ${family}`
    const base = Math.round(em * 1.5)
    ctx.fillStyle = 'black'
    ctx.fillText(ch, pad, base)
    const advance = Math.round(ctx.measureText(ch).width * 100) / 100
    const { width, height } = canvas
    const alpha = ctx.getImageData(0, 0, width, height).data
    let x0 = width
    let y0 = height
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (alpha[(y * width + x) * 4 + 3] >= 128) {
          x0 = Math.min(x0, x)
          x1 = Math.max(x1, x)
          y0 = Math.min(y0, y)
          y1 = Math.max(y1, y)
        }
    if (x1 < 0) throw new Error(`glyph ${ch} drew nothing`)
    const w = x1 - x0 + 1
    const h = y1 - y0 + 1
    const rowBytes = Math.ceil(w / 8)
    const bits = Buffer.alloc(rowBytes * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (alpha[((y0 + y) * width + x0 + x) * 4 + 3] >= 128) bits[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7)
    glyphs.set(ch.charCodeAt(0), { advance, llx: x0 - pad, lly: base - (y1 + 1), w, h, bits })
  }
  const ctx = createCanvas(10, 10).getContext('2d')
  ctx.font = `${em}px ${family}`
  // The gap between words, in thousandths of the font size (TJ's unit).
  const gap = Math.round((ctx.measureText(' ').width / em) * 1000)
  return { size, glyphs, gap }
}

const used = { regular: new Set(), bold: new Set() }
for (const page of pages) for (const p of page) for (const ch of p.text.replace(/ /g, '')) used[p.bold ? 'bold' : 'regular'].add(ch)
for (let n = 1; n <= pages.length; n++) for (const ch of String(n)) used.regular.add(ch)
for (const set of Object.values(used))
  for (const ch of set) if (ch.charCodeAt(0) < 33 || ch.charCodeAt(0) > 126) throw new Error(`not printable ASCII: ${JSON.stringify(ch)}`)
const fonts = {
  F1: makeFont('ExamSerif', 11, [...used.regular].sort()),
  F2: makeFont('ExamSerifBold', 12, [...used.bold].sort())
}

/** Width of a word in points. */
const wordWidth = (font, word) => [...word].reduce((s, ch) => s + font.glyphs.get(ch.charCodeAt(0)).advance * PT_PER_PX, 0)

const esc = (s) => s.replace(/[\\()]/g, (c) => '\\' + c)

/** One page's content: lines of TJ arrays, relative moves as pdfTeX writes them. */
function pageContent(page, number) {
  const left = 72
  const width = 468
  let out = 'BT\n'
  let x = 0
  let y = 0
  const move = (nx, ny) => {
    out += `${(nx - x).toFixed(3)} ${(ny - y).toFixed(3)} Td `
    x = nx
    y = ny
  }
  let at = 720
  let current = ''
  for (const para of page) {
    const name = para.bold ? 'F2' : 'F1'
    const font = fonts[name]
    if (current !== name) {
      out += `/${name} ${font.size} Tf `
      current = name
    }
    const gapPt = (font.gap / 1000) * font.size
    const lineHeight = font.size * 1.3
    let line = []
    let lineWidth = 0
    const flush = () => {
      if (line.length === 0) return
      move(left, at)
      out += '[' + line.map((w) => `(${esc(w)})`).join(`-${font.gap}`) + ']TJ\n'
      at -= lineHeight
      line = []
      lineWidth = 0
    }
    for (const word of para.text.split(' ')) {
      const ww = wordWidth(font, word)
      if (line.length > 0 && lineWidth + gapPt + ww > width) flush()
      lineWidth += (line.length > 0 ? gapPt : 0) + ww
      line.push(word)
    }
    flush()
    at -= lineHeight * 0.6
  }
  if (current !== 'F1') out += `/F1 ${fonts.F1.size} Tf `
  move(306 - wordWidth(fonts.F1, String(number)) / 2, 60)
  out += `[(${number})]TJ\nET\n`
  return out
}

// ── PDF writing ──
const objects = [] // index 0 → object 1
const add = (o) => {
  objects.push(o)
  return objects.length
}
const stream = (dict, data) => ({ dict, data })
const catalog = add(null)
const pagesObj = add(null)

function writeFont(font) {
  const codes = [...font.glyphs.keys()].sort((a, b) => a - b)
  const first = codes[0]
  const last = codes[codes.length - 1]
  const procs = []
  let box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const code of codes) {
    const g = font.glyphs.get(code)
    const head = `${g.advance} 0 ${g.llx} ${g.lly} ${g.llx + g.w} ${g.lly + g.h} d1\nq\n${g.w} 0 0 ${g.h} ${g.llx} ${g.lly} cm\nBI\n/W ${g.w}\n/H ${g.h}\n/IM true\n/BPC 1\n/D [1 0]\nID `
    const data = Buffer.concat([Buffer.from(head, 'latin1'), g.bits, Buffer.from('\nEI\nQ\n', 'latin1')])
    procs.push(`/a${code} ${add(stream('<< /Filter /FlateDecode', deflateSync(data)))} 0 R`)
    box = [Math.min(box[0], g.llx), Math.min(box[1], g.lly), Math.max(box[2], g.llx + g.w), Math.max(box[3], g.lly + g.h)]
  }
  const charProcs = add(`<< ${procs.join(' ')} >>`)
  const widths = []
  for (let c = first; c <= last; c++) widths.push(font.glyphs.get(c)?.advance ?? 0)
  const encoding = add(`<< /Type /Encoding /Differences [${codes.map((c) => `${c} /a${c}`).join(' ')}] >>`)
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Exam+0) /Ordering (T1UV) /Supplement 0 >> def\n' +
    '/CMapName /Exam+0 def\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n' +
    `${codes.length} beginbfrange\n${codes.map((c) => `<${c.toString(16).padStart(2, '0')}> <${c.toString(16).padStart(2, '0')}> <fffd>`).join('\n')}\nendbfrange\n` +
    'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n'
  const toUnicode = add(stream('<< /Filter /FlateDecode', deflateSync(Buffer.from(cmap, 'latin1'))))
  const fm = (PT_PER_PX / font.size).toFixed(7)
  return add(
    `<< /Type /Font /Subtype /Type3 /FontBBox [${box.join(' ')}] /FontMatrix [${fm} 0 0 ${fm} 0 0] /Resources << /ProcSet [/PDF /ImageB] >> ` +
      `/FirstChar ${first} /LastChar ${last} /Widths [${widths.join(' ')}] /Encoding ${encoding} 0 R /CharProcs ${charProcs} 0 R /ToUnicode ${toUnicode} 0 R >>`
  )
}

const fontRefs = Object.fromEntries(Object.entries(fonts).map(([name, font]) => [name, writeFont(font)]))
const kids = []
pages.forEach((page, i) => {
  const contents = add(stream('<< /Filter /FlateDecode', deflateSync(Buffer.from(pageContent(page, i + 1), 'latin1'))))
  const fontDict = Object.entries(fontRefs)
    .map(([name, ref]) => `/${name} ${ref} 0 R`)
    .join(' ')
  kids.push(`${add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontDict} >> /ProcSet [/PDF /Text] >> /Contents ${contents} 0 R >>`)} 0 R`)
})
objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`
objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`

const chunks = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
let offset = chunks[0].length
const offsets = []
objects.forEach((o, i) => {
  offsets.push(offset)
  const body =
    typeof o === 'string'
      ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
      : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict} /Length ${o.data.length} >>\nstream\n`, 'latin1'), o.data, Buffer.from('\nendstream\nendobj\n', 'latin1')])
  chunks.push(body)
  offset += body.length
})
chunks.push(
  Buffer.from(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
      offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
      `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
    'latin1'
  )
)
const pdf = Buffer.concat(chunks)
writeFileSync(outPath, pdf)
console.log(`wrote ${outPath}: ${pages.length} pages, ${pdf.length} bytes`)
