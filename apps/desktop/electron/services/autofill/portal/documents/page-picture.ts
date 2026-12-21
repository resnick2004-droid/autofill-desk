/**
 * A PDF page as one grey picture, for text recognition (text-recognition.ts). Pure pdf.js, no
 * canvas: the page's drawing instructions (`getOperatorList`) are walked for the pictures it paints
 * (JPEG, Flate, CCITT, and JBIG2 / JPEG 2000 through pdf.js's own WebAssembly decoders, read from
 * disk), each already decoded by pdf.js, and they are laid onto one grey page in display
 * orientation (the page's /Rotate and every picture's placement applied) at about the scan's own
 * resolution. Repeated tiles (`…Repeat`, `…Group` operators, used for patterns) are skipped.
 *
 * Text is drawn only when asked (`PictureOptions.text`), for a file whose text layer no font could
 * decode (document-reader.ts): its glyphs (page-glyphs.ts) are filled black over the pictures, at
 * the most the limits allow. A scan's own text layer is read by document-reader.ts, so it is not
 * drawn: recognition would read it a second time. Other vector drawings (rules, charts) are never
 * drawn.
 *
 * This is the part of recognition that runs in JavaScript (decoding a 300 dpi page and laying it
 * out is 0.1–0.4 s of uninterrupted work on a fast laptop): it runs in its own worker thread
 * (page-picture-worker.ts), never in the app's main thread when that thread can be started. The same
 * code runs in both places, so the picture — and the recognised text — is the same.
 *
 * Imports nothing from Electron or the recognition engine: the worker thread loads only this,
 * page-glyphs.ts, pdfjs-node.ts and pdf.js.
 */
import { applyTextOp, fillOutline, IDENTITY, mul, newTextState, outlineOf, setFont, showGlyphs, type Matrix, type OpList, type Outline, type PdfFont, type TextState } from './page-glyphs'
import { findCMapDir, findWasmDir, LocalBinaryData, type PdfJsModule } from './pdfjs-node'

/** How a page is laid out (OCR_LIMITS in text-recognition.ts holds the values the app uses). */
export interface PictureLimits {
  /** Resolution the page is laid out at: the scan's own, kept within these bounds (dots per inch). */
  minDpi: number
  maxDpi: number
  /** Pixels of one laid-out page at most. */
  maxPagePixels: number
}

export const DEFAULT_PICTURE_LIMITS: PictureLimits = { minDpi: 200, maxDpi: 300, maxPagePixels: 12_000_000 }

export interface PictureOptions {
  /** Draw the page's text as well (a file whose text layer cannot be read). */
  text?: boolean
}

/**
 * White paper kept around drawn text, in page units (1/8 inch): the recogniser misreads letters
 * that touch the picture's edge (Tesseract's own advice is a white border).
 */
const TEXT_MARGIN = 9

/** A decoded picture as grey levels, 0 = black. For a stencil mask, 0 = paint, 255 = leave. */
interface Gray {
  width: number
  height: number
  data: Uint8Array
}

interface Draw {
  pic: Gray
  mask: boolean
  /** Unit square (picture) → page space. */
  ctm: Matrix
  /** Part of a Type 3 glyph's drawing, not a picture of the page. */
  glyph?: boolean
}

/** A 1×1 stencil that paints: a glyph's `paintSolidColorImageMask` fills its unit square. */
const SOLID: Gray = { width: 1, height: 1, data: new Uint8Array([0]) }

/** pdf.js decoded image data as the display layer receives it (ImageKind 1/2/3). */
interface PdfImageData {
  width: number
  height: number
  kind?: number
  data?: Uint8Array | Uint8ClampedArray | string
  bitmap?: unknown
}

function unpackBits(data: ArrayLike<number>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height)
  const stride = (width + 7) >> 3
  for (let y = 0; y < height; y++) {
    const row = y * stride
    const o = y * width
    for (let x = 0; x < width; x++) out[o + x] = data[row + (x >> 3)] & (0x80 >> (x & 7)) ? 255 : 0
  }
  return out
}

/** pdf.js image data → grey. null for shapes this does not handle (an ImageBitmap). */
function toGray(img: PdfImageData, ImageKind: { GRAYSCALE_1BPP: number; RGB_24BPP: number; RGBA_32BPP: number }): Gray | null {
  const { width, height, data } = img
  if (!width || !height || !data || typeof data === 'string') return null
  const n = width * height
  if (img.kind === ImageKind.GRAYSCALE_1BPP) return { width, height, data: unpackBits(data, width, height) }
  const out = new Uint8Array(n)
  if (img.kind === ImageKind.RGB_24BPP && data.length >= n * 3) {
    for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8
    return { width, height, data: out }
  }
  if (img.kind === ImageKind.RGBA_32BPP && data.length >= n * 4) {
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const y = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8
      const a = data[j + 3]
      out[i] = (y * a + 255 * (255 - a)) / 255 // over white paper
    }
    return { width, height, data: out }
  }
  return null
}

/** A stencil mask's bits: bit 0 paints (pdf.js has already applied /Decode). */
function maskToGray(img: PdfImageData): Gray | null {
  const { width, height, data } = img
  if (!width || !height || !data || typeof data === 'string') return null
  if (data.length < ((width + 7) >> 3) * height) return null
  return { width, height, data: unpackBits(data, width, height) }
}

function objData(objs: { get: (id: string, cb: (d: unknown) => void, err?: (e: unknown) => void) => unknown }, id: string, ms: number): Promise<unknown> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    try {
      objs.get(
        id,
        (d) => {
          clearTimeout(t)
          resolve(d)
        },
        () => {
          clearTimeout(t)
          resolve(null)
        }
      )
    } catch {
      clearTimeout(t)
      resolve(null)
    }
  })
}

export type PdfPage = Awaited<ReturnType<Awaited<ReturnType<PdfJsModule['getDocument']>['promise']>['getPage']>>

/** What a page paints that is read: its pictures, and (when asked) its text's glyphs. */
interface PageMarks {
  draws: Draw[]
  outlines: Outline[]
}

/** The pictures a page paints, each with its placement, and with `text` its glyphs (page-glyphs.ts). */
async function pageMarks(page: PdfPage, pdfjs: PdfJsModule, text: boolean): Promise<PageMarks> {
  const { OPS, ImageKind } = pdfjs
  const ops = await page.getOperatorList({ intent: 'display', annotationMode: pdfjs.AnnotationMode.DISABLE })
  const marks: PageMarks = { draws: [], outlines: [] }
  const lookup = (id: unknown): Promise<unknown> => {
    if (typeof id !== 'string') return Promise.resolve(null)
    const objs = (id.startsWith('g_') ? page.commonObjs : page.objs) as unknown as Parameters<typeof objData>[0]
    return objData(objs, id, 5_000)
  }
  const fonts = new Map<string, PdfFont | null>()
  const fontOf = async (id: unknown): Promise<PdfFont | null> => {
    if (typeof id !== 'string') return null
    if (!fonts.has(id)) fonts.set(id, ((await lookup(id)) as PdfFont | null) ?? null)
    return fonts.get(id) ?? null
  }
  const common = page.commonObjs as unknown as { has(id: string): boolean; get(id: string): unknown }
  const pathOf = (id: string): ArrayLike<number> | null => {
    try {
      const path = common.has(id) ? (common.get(id) as { path?: ArrayLike<number> } | null)?.path : null
      return path && path.length > 0 ? path : null
    } catch {
      return null
    }
  }
  const fills = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke, OPS.rawFillPath])
  const evenOdd = new Set<number>([OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke])

  /**
   * One instruction list from `base`: the page's (with its text state `ts` when text is drawn), or a
   * Type 3 glyph's own drawing (`glyph`), whose filled paths are drawn too.
   */
  const walk = async (list: OpList, base: Matrix, glyph: boolean, ts: TextState | null): Promise<void> => {
    let ctm = base
    let state = ts
    // The text state is saved and restored with the transform, as in pdf.js's canvas
    const stack: Array<{ ctm: Matrix; state: TextState | null }> = []
    const save = (): void => {
      stack.push({ ctm, state: state && { ...state } })
    }
    const restore = (): void => {
      const top = stack.pop()
      if (!top) return
      ctm = top.ctm
      state = top.state
    }
    for (let i = 0; i < list.fnArray.length; i++) {
      const fn = list.fnArray[i]
      const args = list.argsArray[i] as unknown[] | null
      switch (fn) {
        case OPS.save:
          save()
          break
        case OPS.restore:
          restore()
          break
        case OPS.transform:
          if (Array.isArray(args) && args.length >= 6) ctm = mul(ctm, args as number[])
          break
        case OPS.paintFormXObjectBegin: {
          save()
          const m = args?.[0]
          if (Array.isArray(m) || ArrayBuffer.isView(m)) ctm = mul(ctm, Array.from(m as ArrayLike<number>))
          break
        }
        case OPS.paintFormXObjectEnd:
          restore()
          break
        case OPS.beginGroup: {
          save()
          const m = (args?.[0] as { matrix?: number[] } | undefined)?.matrix
          if (m && m.length >= 6) ctm = mul(ctm, Array.from(m))
          break
        }
        case OPS.endGroup:
          restore()
          break
        case OPS.paintImageXObject:
        case OPS.paintInlineImageXObject: {
          const raw = (fn === OPS.paintImageXObject ? await lookup(args?.[0]) : args?.[0]) as PdfImageData | null
          const pic = raw ? toGray(raw, ImageKind) : null
          if (pic) marks.draws.push({ pic, mask: false, ctm, glyph })
          break
        }
        case OPS.paintImageMaskXObject: {
          let raw = args?.[0] as PdfImageData | null
          if (raw && typeof raw.data === 'string') raw = (await lookup(raw.data)) as PdfImageData | null
          const pic = raw ? maskToGray(raw) : null
          if (pic) marks.draws.push({ pic, mask: true, ctm, glyph })
          break
        }
        case OPS.paintSolidColorImageMask:
          if (glyph) marks.draws.push({ pic: SOLID, mask: true, ctm, glyph })
          break
        case OPS.constructPath: {
          const op = args?.[0] as number
          const data = (args?.[1] as unknown[] | null)?.[0] as ArrayLike<number> | null | undefined
          if (!glyph || !fills.has(op) || !data || typeof data.length !== 'number') break
          const o = outlineOf(data, ctm, evenOdd.has(op))
          if (o) marks.outlines.push(o)
          break
        }
        case OPS.setFont:
          if (state) setFont(state, await fontOf(args?.[0]), Number(args?.[1]) || 0)
          break
        case OPS.showText:
          if (state) for (const g of showGlyphs(state, args?.[0], ctm, pathOf, marks.outlines)) await walk(g.list, g.m, true, null)
          break
        default:
          if (state) applyTextOp(state, fn, args, OPS)
          break
      }
    }
  }
  await walk(ops, IDENTITY, false, text ? newTextState() : null)
  return marks
}

export interface PagePicture {
  /** Grey levels, 0 = black, row by row. */
  data: Uint8Array
  width: number
  height: number
  dpi: number
  /** Share of dark pixels. */
  ink: number
}

/**
 * Lays a page's pictures (and with `opts.text` its text) onto one grey page in display
 * orientation. Only the area they cover is laid out (margins outside it carry nothing to read).
 * null when the page paints none of them.
 */
export async function pagePicture(
  page: PdfPage,
  pdfjs: PdfJsModule,
  limits: PictureLimits = DEFAULT_PICTURE_LIMITS,
  opts: PictureOptions = {}
): Promise<PagePicture | null> {
  const { draws, outlines } = await pageMarks(page, pdfjs, opts.text === true)
  if (draws.length === 0 && outlines.length === 0) return null
  const vp1 = page.getViewport({ scale: 1 })
  const pageArea = vp1.width * vp1.height
  const hasText = outlines.length > 0 || draws.some((d) => d.glyph)

  // The scan's own resolution: the densest picture among those that cover a real part of the page.
  // Drawn text has none of its own: it is laid out at the most the limits allow.
  let density = hasText ? limits.maxDpi / 72 : 0
  for (const d of draws) {
    if (d.glyph) continue
    const m = mul(vp1.transform, d.ctm)
    const area = Math.abs(m[0] * m[3] - m[1] * m[2])
    if (area < pageArea * 0.02) continue
    const du = Math.hypot(m[0], m[1])
    const dv = Math.hypot(m[2], m[3])
    if (du > 0 && dv > 0) density = Math.max(density, d.pic.width / du, d.pic.height / dv)
  }
  if (density === 0) return null
  let scale = Math.min(Math.max(density, limits.minDpi / 72), limits.maxDpi / 72)

  // The covered area (in scale-1 device units), clipped to the page.
  let bx0 = Infinity
  let by0 = Infinity
  let bx1 = -Infinity
  let by1 = -Infinity
  for (const d of draws) {
    const m = mul(vp1.transform, d.ctm)
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1]
    ]) {
      const x = m[0] * u + m[2] * v + m[4]
      const y = m[1] * u + m[3] * v + m[5]
      bx0 = Math.min(bx0, x)
      by0 = Math.min(by0, y)
      bx1 = Math.max(bx1, x)
      by1 = Math.max(by1, y)
    }
  }
  for (const o of outlines) {
    const [x0, y0, x1, y1] = o.box
    for (const [x, y] of [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1]
    ]) {
      const dx = vp1.transform[0] * x + vp1.transform[2] * y + vp1.transform[4]
      const dy = vp1.transform[1] * x + vp1.transform[3] * y + vp1.transform[5]
      bx0 = Math.min(bx0, dx)
      by0 = Math.min(by0, dy)
      bx1 = Math.max(bx1, dx)
      by1 = Math.max(by1, dy)
    }
  }
  if (hasText) {
    bx0 -= TEXT_MARGIN
    by0 -= TEXT_MARGIN
    bx1 += TEXT_MARGIN
    by1 += TEXT_MARGIN
  }
  bx0 = Math.max(0, bx0)
  by0 = Math.max(0, by0)
  bx1 = Math.min(vp1.width, bx1)
  by1 = Math.min(vp1.height, by1)
  if (bx1 - bx0 < 1 || by1 - by0 < 1) return null
  const covered = (bx1 - bx0) * (by1 - by0)
  if (covered * scale * scale > limits.maxPagePixels) scale = Math.sqrt(limits.maxPagePixels / covered)

  const W = Math.max(1, Math.floor((bx1 - bx0) * scale))
  const H = Math.max(1, Math.floor((by1 - by0) * scale))
  const out = new Uint8Array(W * H).fill(255)
  // Page space → output pixels: the viewport, then scale, then shift to the covered area.
  const toOut: Matrix = [scale, 0, 0, scale, -bx0 * scale, -by0 * scale]
  for (const d of draws) {
    const m = mul(toOut, mul(vp1.transform, d.ctm))
    const det = m[0] * m[3] - m[1] * m[2]
    if (Math.abs(det) < 1e-9) continue
    // Output (X, Y) → unit square (u, v).
    const ia = m[3] / det
    const ib = -m[1] / det
    const ic = -m[2] / det
    const id = m[0] / det
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1]
    ]) {
      const x = m[0] * u + m[2] * v + m[4]
      const y = m[1] * u + m[3] * v + m[5]
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
    const X0 = Math.max(0, Math.floor(x0))
    const Y0 = Math.max(0, Math.floor(y0))
    const X1 = Math.min(W, Math.ceil(x1))
    const Y1 = Math.min(H, Math.ceil(y1))
    const { width: w, height: h, data: src } = d.pic
    for (let Y = Y0; Y < Y1; Y++) {
      const py = Y + 0.5 - m[5]
      let px = X0 + 0.5 - m[4]
      let u = ia * px + ic * py
      let v = ib * px + id * py
      const row = Y * W
      for (let X = X0; X < X1; X++, u += ia, v += ib) {
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
        // Bilinear sample; picture row 0 is the top (v = 1).
        const sx = u * w - 0.5
        const sy = (1 - v) * h - 0.5
        let xa = Math.floor(sx)
        let ya = Math.floor(sy)
        const fx = sx - xa
        const fy = sy - ya
        let xb = xa + 1
        let yb = ya + 1
        if (xa < 0) xa = 0
        if (ya < 0) ya = 0
        if (xb >= w) xb = w - 1
        if (yb >= h) yb = h - 1
        const top = src[ya * w + xa] * (1 - fx) + src[ya * w + xb] * fx
        const bottom = src[yb * w + xa] * (1 - fx) + src[yb * w + xb] * fx
        const g = top * (1 - fy) + bottom * fy
        const o = row + X
        if (d.mask) {
          if (g < out[o]) out[o] = g
        } else out[o] = g
      }
      px = 0
    }
  }
  // Text is filled last, over the pictures, so a picture under it never hides it
  const pageToOut = mul(toOut, vp1.transform)
  for (const o of outlines) fillOutline(out, W, H, o, pageToOut)
  let dark = 0
  for (let i = 0; i < out.length; i++) if (out[i] < 128) dark++
  return { data: out, width: W, height: H, dpi: Math.round(scale * 72), ink: dark / out.length }
}

/** Binary PGM (P5): a format the recogniser's image reader (Leptonica) reads natively. */
export function toPgm(p: PagePicture): Buffer {
  const head = Buffer.from(`P5\n${p.width} ${p.height}\n255\n`, 'latin1')
  return Buffer.concat([head, Buffer.from(p.data.buffer, p.data.byteOffset, p.data.byteLength)])
}

/** Opens a PDF for its page pictures (pdf.js in this thread; files it asks for are read from disk). */
export function openPicturePdf(pdfjs: PdfJsModule, bytes: Uint8Array): ReturnType<PdfJsModule['getDocument']> {
  // pdf.js takes ownership of (and detaches) the array it is given: always a private copy.
  const data = new Uint8Array(bytes.length)
  data.set(bytes)
  const wasmDir = findWasmDir()
  const cMapDir = findCMapDir()
  return pdfjs.getDocument({
    data,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    // Picture decoders for JBIG2 / JPEG 2000 (read from disk by LocalBinaryData).
    useWasm: !!wasmDir,
    wasmUrl: wasmDir ? 'local-wasm/' : undefined,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    stopAtErrors: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    useWorkerFetch: false,
    cMapPacked: true,
    cMapUrl: cMapDir ? 'local-cmaps/' : undefined,
    BinaryDataFactory: LocalBinaryData as never
  } as Parameters<PdfJsModule['getDocument']>[0])
}
