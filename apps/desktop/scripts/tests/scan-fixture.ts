/**
 * Longer synthetic scans for timing and progress tests, built from the four page pictures of
 * fixtures/scanned-reading.pdf (fixtures/make-scanned-reading.mjs: a colour JPEG, a 1-bit picture, a
 * sideways 1-bit stencil mask on a /Rotate 90 page, a CCITT G4 picture). Each page of the result is
 * one of those pictures, in turn, as its own image object (so pdf.js decodes every page afresh, as
 * it would a real scan), with no text layer at all. `salt` changes the file's bytes (a comment
 * line) without changing any page, so two scans of the same length are two different files.
 * Not a suite: imported by suites.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'

export function fixtureDir(): string {
  const candidates = [
    join(__dirname, '..', 'scripts', 'tests', 'fixtures'), // bundle in apps/desktop/out/
    join(__dirname, 'fixtures'), // run from source
    join(process.cwd(), 'apps', 'desktop', 'scripts', 'tests', 'fixtures')
  ]
  const dir = candidates.find((d) => existsSync(join(d, 'scanned-reading.pdf')))
  if (!dir) throw new Error('fixtures/scanned-reading.pdf not found')
  return dir
}

interface FixtureImage {
  dict: string
  data: Buffer
}

let images: FixtureImage[] | null = null

/** The four image objects of the fixture, in page order (style 0..3 of the generator). */
function fixtureImages(): FixtureImage[] {
  if (images) return images
  const pdf = readFileSync(join(fixtureDir(), 'scanned-reading.pdf'))
  const text = pdf.toString('latin1')
  const re = /\d+ 0 obj\n(<< \/Type \/XObject \/Subtype \/Image[^\n]*?) \/Length (\d+) >>\nstream\n/g
  const out: FixtureImage[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const start = m.index + m[0].length
    out.push({ dict: m[1], data: pdf.subarray(start, start + Number(m[2])) })
  }
  if (out.length !== 4) throw new Error(`expected 4 page pictures in the fixture, found ${out.length}`)
  images = out
  return out
}

type PdfObj = string | { dict: string; data: Buffer }

function writePdf(objects: PdfObj[], salt: string): Buffer {
  const chunks: Buffer[] = [Buffer.from(`%PDF-1.5\n%\xe2\xe3\xcf\xd3\n%${salt}\n`, 'latin1')]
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

let heavyImage: FixtureImage | null = null

/**
 * Fixture page 2 (a 1-bit picture at 200 dpi) as an 8-bit grey picture at 300 dpi (2550 × 3300,
 * 8.4 M pixels): the size of a library scan of a US Letter page, the heaviest page the reader
 * lays out (OCR_LIMITS.maxPagePixels is 12 M).
 */
function heavyFixtureImage(): FixtureImage {
  if (heavyImage) return heavyImage
  const src = fixtureImages()[1]
  const w = Number(/\/Width (\d+)/.exec(src.dict)?.[1])
  const h = Number(/\/Height (\d+)/.exec(src.dict)?.[1])
  const bits = inflateSync(src.data)
  const stride = (w + 7) >> 3
  const W = Math.round((w * 3) / 2)
  const H = Math.round((h * 3) / 2)
  const out = Buffer.alloc(W * H)
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.floor((y * 2) / 3))
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.floor((x * 2) / 3))
      out[y * W + x] = bits[sy * stride + (sx >> 3)] & (0x80 >> (sx & 7)) ? 236 : 30
    }
  }
  heavyImage = {
    dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
    data: deflateSync(out)
  }
  return heavyImage
}

let colourImage: FixtureImage | null = null

/** The heavy page as a colour picture (RGB, 300 dpi, a slightly warm paper): three times the data to decode. */
function colourFixtureImage(): FixtureImage {
  if (colourImage) return colourImage
  const grey = heavyFixtureImage()
  const W = Number(/\/Width (\d+)/.exec(grey.dict)?.[1])
  const H = Number(/\/Height (\d+)/.exec(grey.dict)?.[1])
  const g = inflateSync(grey.data)
  const out = Buffer.alloc(W * H * 3)
  for (let i = 0; i < W * H; i++) {
    const v = g[i]
    out[i * 3] = v
    out[i * 3 + 1] = Math.max(0, v - 6)
    out[i * 3 + 2] = Math.max(0, v - 18)
  }
  colourImage = {
    dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
    data: deflateSync(out)
  }
  return colourImage
}

/**
 * An N-page scan (pictures only, no text layer): page p shows fixture page ((p - 1) mod 4) + 1.
 * `heavy`: every page is the 300 dpi grey picture of fixture page 2 instead; `colour`: the same
 * page as a 300 dpi colour picture (the slowest picture to make). `hiddenNoise`: every page also
 * carries an invisible text layer of glyph noise, as a PDF whose fonts have no Unicode map does.
 */
export function buildLongScan(pages: number, salt = 'scan', opts: { heavy?: boolean; colour?: boolean; hiddenNoise?: boolean } = {}): Buffer {
  const big = opts.colour ? colourFixtureImage() : opts.heavy ? heavyFixtureImage() : null
  const imgs = big ? [big, big, big, big] : fixtureImages()
  const objects: PdfObj[] = ['<< /Type /Catalog /Pages 2 0 R >>', '']
  const kids: string[] = []
  if (opts.hiddenNoise) objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') // object 3
  const noise = Array.from({ length: 60 }, (_, i) => `(${Array.from({ length: 8 }, (_, j) => 'xqzt' + 'bcdfghjklmnp'[(i + j) % 12] + 'wv#%').join(' ')}) Tj T*`).join('\n')
  for (let p = 0; p < pages; p++) {
    const style = p % 4
    objects.push({ dict: imgs[style].dict, data: imgs[style].data })
    const img = objects.length
    const sideways = style === 2 && !big
    const paint = sideways ? '0 g q 792 0 0 612 0 0 cm /Im0 Do Q\n' : 'q 612 0 0 792 0 0 cm /Im0 Do Q\n'
    const layer = opts.hiddenNoise ? `BT /F1 9 Tf 3 Tr 11 TL 20 770 Td\n${noise}\nET\n` : ''
    objects.push({ dict: '<<', data: Buffer.from(paint + layer, 'latin1') })
    const contents = objects.length
    objects.push(
      `<< /Type /Page /Parent 2 0 R ${sideways ? '/MediaBox [0 0 792 612] /Rotate 90' : '/MediaBox [0 0 612 792]'} /Resources << ${opts.hiddenNoise ? '/Font << /F1 3 0 R >> ' : ''}/XObject << /Im0 ${img} 0 R >> >> /Contents ${contents} 0 R >>`
    )
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`
  return writePdf(objects, salt)
}
