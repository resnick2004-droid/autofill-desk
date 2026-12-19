/**
 * Makes `scanned-reading.pdf`, the synthetic scanned reading used by scripts/tests/text-recognition.test.ts.
 *
 * How the fixture was made (2026-12-11, macOS 15, Node 22):
 *   node apps/desktop/scripts/tests/fixtures/make-scanned-reading.mjs
 * The prose is invented for this test (scanned-reading.txt, pages split at "=== page ==="); nothing
 * comes from a real course or person. Each page is drawn as a picture with @napi-rs/canvas (the
 * optional canvas package pdf.js itself installs; used here only, never by the app) in the Georgia
 * font, made to look scanned (grey paper, speckles, a slight tilt on page 1), and written into a PDF
 * by hand with no text layer except a 27-character scanner stamp on page 1. The four pages use
 * four ways scans store a page picture, so each decoding path is exercised:
 *   1. a colour JPEG (DCTDecode) at 150 dpi, tilted 0.4 degrees;
 *   2. a 1-bit black-and-white picture (FlateDecode) at 200 dpi;
 *   3. a 1-bit stencil mask (/ImageMask) at 200 dpi, stored sideways on a page with /Rotate 90;
 *   4. a CCITT Group 4 fax-coded picture (CCITTFaxDecode, K -1) at 200 dpi, coded by the small
 *      T.6 encoder below (pdf.js decodes it with its WebAssembly decoder, jbig2.wasm).
 *
 * `--pages N --out FILE` writes an N-page scan (the four pages repeated) for timing runs.
 * `--stamp --out FILE` adds the same two-line archive stamp to every page as real PDF text (the way
 * a library's download system prints one over a scan): `stamped-scan.pdf` was made that way
 *   node apps/desktop/scripts/tests/fixtures/make-scanned-reading.mjs --stamp --out apps/desktop/scripts/tests/fixtures/stamped-scan.pdf
 */
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const argValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const outPath = argValue('--out') || join(here, 'scanned-reading.pdf')
const truth = readFileSync(join(here, 'scanned-reading.txt'), 'utf8').split(/^=== page ===$/m).map((p) => p.trim())
const pageCount = Number(argValue('--pages') || truth.length)

GlobalFonts.registerFromPath('/System/Library/Fonts/Supplemental/Georgia.ttf', 'ScanSerif')
GlobalFonts.registerFromPath('/System/Library/Fonts/Supplemental/Georgia Bold.ttf', 'ScanSerifBold')

// Deterministic speckles.
let seed = 20261211
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

/** Draws one page of prose; returns its RGBA canvas. */
function drawPage(text, dpi, tiltDeg) {
  const W = Math.round(8.5 * dpi)
  const H = Math.round(11 * dpi)
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'rgb(243,241,236)'
  ctx.fillRect(0, 0, W, H)
  ctx.save()
  ctx.translate(W / 2, H / 2)
  ctx.rotate((tiltDeg * Math.PI) / 180)
  ctx.translate(-W / 2, -H / 2)
  ctx.fillStyle = 'rgb(28,28,30)'
  const pt = dpi / 72
  const left = 1 * dpi
  const width = W - 2 * dpi
  let y = 1 * dpi
  const [title, ...paras] = text.split(/\n\s*\n/)
  ctx.font = `${16 * pt}px ScanSerifBold`
  y += 16 * pt
  ctx.fillText(title.trim(), left, y)
  y += 16 * pt * 1.2
  ctx.font = `${11.5 * pt}px ScanSerif`
  const lh = 11.5 * pt * 1.45
  for (const para of paras) {
    const words = para.replace(/\s+/g, ' ').trim().split(' ')
    let line = ''
    for (const w of words) {
      const next = line ? `${line} ${w}` : w
      if (ctx.measureText(next).width > width && line) {
        y += lh
        ctx.fillText(line, left, y)
        line = w
      } else line = next
    }
    if (line) {
      y += lh
      ctx.fillText(line, left, y)
    }
    y += lh * 0.7
  }
  ctx.restore()
  // Scanner dust.
  ctx.fillStyle = 'rgb(90,90,90)'
  for (let i = 0; i < 900; i++) ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 2, 1 + rand() * 2)
  return canvas
}

function grayOf(canvas) {
  const { width, height } = canvas
  const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data
  const g = new Uint8Array(width * height)
  for (let i = 0; i < g.length; i++) g[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000
  return { width, height, g }
}

/** 1 bit per pixel, rows padded to a byte, 0 = ink (black / paint), 1 = paper. */
function packBits({ width, height, g }) {
  const rowBytes = Math.ceil(width / 8)
  const out = Buffer.alloc(rowBytes * height, 0xff)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (g[y * width + x] < 140) out[y * rowBytes + (x >> 3)] &= ~(0x80 >> (x & 7))
    }
  }
  return out
}

/** Turns a grey picture a quarter turn anticlockwise (stored sideways). */
function rotateCcw({ width, height, g }) {
  const r = new Uint8Array(width * height)
  // New size: height × width. New (x', y') = (y, width - 1 - x).
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) r[(width - 1 - x) * height + y] = g[y * width + x]
  return { width: height, height: width, g: r }
}

// ── CCITT Group 4 (ITU-T T.6) encoder, enough for a black-and-white page ──
const WHITE_TERM = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100'.split(' ')
const WHITE_MAKEUP = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011'.split(' ')
const BLACK_TERM = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111'.split(' ')
const BLACK_MAKEUP = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101'.split(' ')
const EXT_MAKEUP = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111'.split(' ') // 1792..2560

function runCode(len, black) {
  const term = black ? BLACK_TERM : WHITE_TERM
  const makeup = black ? BLACK_MAKEUP : WHITE_MAKEUP
  let out = ''
  while (len >= 2560 + 64) {
    out += EXT_MAKEUP[12]
    len -= 2560
  }
  if (len >= 64) {
    const m = Math.floor(len / 64) * 64
    out += m <= 1728 ? makeup[m / 64 - 1] : EXT_MAKEUP[(m - 1792) / 64]
    len -= m
  }
  return out + term[len]
}

/** Group 4 encoding of a picture (black = grey below 140). Returns the coded bytes, EOFB included. */
function encodeG4({ width, height, g }) {
  let bits = ''
  const bytes = []
  const put = (s) => {
    bits += s
    while (bits.length >= 8) {
      bytes.push(parseInt(bits.slice(0, 8), 2))
      bits = bits.slice(8)
    }
  }
  const changes = (y) => {
    const c = []
    let prev = 0
    for (let x = 0; x < width; x++) {
      const b = g[y * width + x] < 140 ? 1 : 0
      if (b !== prev) {
        c.push(x)
        prev = b
      }
    }
    return c
  }
  let ref = []
  for (let y = 0; y < height; y++) {
    const cur = changes(y)
    let a0 = -1
    let color = 0
    while (a0 < width) {
      const a1 = cur.find((p) => p > a0 || (a0 < 0 && p >= 0)) ?? width
      // b1: first change on the reference line right of a0 to the opposite colour (index parity:
      // even indices are changes to black).
      let bi = ref.findIndex((p, i) => (p > a0 || (a0 < 0 && p >= 0)) && i % 2 === color)
      const b1 = bi >= 0 ? ref[bi] : width
      const b2 = bi >= 0 && bi + 1 < ref.length ? ref[bi + 1] : width
      if (b2 < a1) {
        put('0001') // pass
        a0 = b2
        continue
      }
      const d = a1 - b1
      if (Math.abs(d) <= 3) {
        put(['0000010', '000010', '010', '1', '011', '000011', '0000011'][d + 3])
        a0 = a1
        color = 1 - color
        continue
      }
      const a2 = cur.find((p) => p > a1) ?? width
      put('001' + runCode(a1 - Math.max(0, a0), color === 1) + runCode(a2 - a1, color === 0))
      a0 = a2
    }
    ref = cur
  }
  put('000000000001000000000001') // EOFB
  if (bits.length) put('0'.repeat(8 - bits.length))
  return Buffer.from(bytes)
}

function jpegComponents(jpg) {
  for (let i = 2; i < jpg.length - 9; ) {
    if (jpg[i] !== 0xff) return 3
    const marker = jpg[i + 1]
    const len = jpg.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc2) return jpg[i + 9]
    i += 2 + len
  }
  return 3
}

// ── PDF writing ──
const objects = [] // index 0 → object 1
const add = (o) => {
  objects.push(o)
  return objects.length
}
const catalog = add(null)
const pagesObj = add(null)
const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
const stream = (dict, data) => ({ dict, data })
const kids = []

for (let p = 0; p < pageCount; p++) {
  const style = p % 4
  const text = truth[p % truth.length]
  let content = ''
  let pageDict = ''
  let img
  if (style === 0) {
    const canvas = drawPage(text, 150, 0.4)
    const jpg = canvas.toBuffer('image/jpeg', 55)
    const comps = jpegComponents(jpg)
    img = add(
      stream(
        `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /${comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode`,
        jpg
      )
    )
    content = 'q 612 0 0 792 0 0 cm /Im0 Do Q\nBT /F1 7 Tf 470 20 Td (Scanned for course reserves) Tj ET\n'
    pageDict = '/MediaBox [0 0 612 792]'
  } else if (style === 1) {
    const gray = grayOf(drawPage(text, 200, 0))
    img = add(
      stream(
        `<< /Type /XObject /Subtype /Image /Width ${gray.width} /Height ${gray.height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`,
        deflateSync(packBits(gray))
      )
    )
    content = 'q 612 0 0 792 0 0 cm /Im0 Do Q\n'
    pageDict = '/MediaBox [0 0 612 792]'
  } else if (style === 3) {
    const gray = grayOf(drawPage(text, 200, 0))
    img = add(
      stream(
        `<< /Type /XObject /Subtype /Image /Width ${gray.width} /Height ${gray.height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${gray.width} /Rows ${gray.height} >>`,
        encodeG4(gray)
      )
    )
    content = 'q 612 0 0 792 0 0 cm /Im0 Do Q\n'
    pageDict = '/MediaBox [0 0 612 792]'
  } else {
    const side = rotateCcw(grayOf(drawPage(text, 200, 0)))
    img = add(
      stream(
        `<< /Type /XObject /Subtype /Image /Width ${side.width} /Height ${side.height} /ImageMask true /BitsPerComponent 1 /Filter /FlateDecode`,
        deflateSync(packBits(side))
      )
    )
    content = '0 g q 792 0 0 612 0 0 cm /Im0 Do Q\n'
    pageDict = '/MediaBox [0 0 792 612] /Rotate 90'
  }
  if (args.includes('--stamp')) {
    content += `BT /F1 7 Tf 9 TL 40 30 Td (Downloaded from the Marrowby Sound Archive reading room on 11 Dec 2026 ${String(p + 3).padStart(2, '0')}:14 UTC) Tj T* (All use subject to the archive's terms and conditions of use. Page ${p + 1} of ${pageCount}) Tj ET\n`
  }
  const contents = add(stream('<<', Buffer.from(content, 'latin1')))
  const page = add(
    `<< /Type /Page /Parent ${pagesObj} 0 R ${pageDict} /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im0 ${img} 0 R >> >> /Contents ${contents} 0 R >>`
  )
  kids.push(`${page} 0 R`)
}
objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`
objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`

const chunks = [Buffer.from('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
let offset = chunks[0].length
const offsets = []
objects.forEach((o, i) => {
  offsets.push(offset)
  let body
  if (typeof o === 'string') body = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
  else
    body = Buffer.concat([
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
      `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
    'latin1'
  )
)
const pdf = Buffer.concat(chunks)
writeFileSync(outPath, pdf)
console.log(`wrote ${outPath}: ${pageCount} pages, ${pdf.length} bytes`)
