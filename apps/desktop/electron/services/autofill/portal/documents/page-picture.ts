/**
 * A scanned PDF page as one grey picture, for text recognition (text-recognition.ts). Pure pdf.js,
 * no canvas: the page's drawing instructions (`getOperatorList`) are walked for the pictures it
 * paints (JPEG, Flate, CCITT, and JBIG2 / JPEG 2000 through pdf.js's own WebAssembly decoders, read
 * from disk), each already decoded by pdf.js, and they are laid onto one grey page in display
 * orientation (the page's /Rotate and every picture's placement applied) at about the scan's own
 * resolution. Vector drawings and text-layer text are not drawn: the text layer is read by
 * document-reader.ts, and a page that is only vector outlines of letters is not a scan. Repeated
 * tiles (`…Repeat`, `…Group` operators, used for patterns and Type 3 glyphs) are skipped.
 *
 * This is the part of recognition that runs in JavaScript (decoding a 300 dpi page and laying it
 * out is 0.1–0.4 s of uninterrupted work on a fast laptop): it runs in its own worker thread
 * (page-picture-worker.ts), never in the app's main thread when that thread can be started. The same
 * code runs in both places, so the picture — and the recognised text — is the same.
 *
 * Imports nothing from Electron or the recognition engine: the worker thread loads only this,
 * pdfjs-node.ts and pdf.js.
 */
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

type Matrix = [number, number, number, number, number, number]

/** m1 × m2: apply m2 first, then m1 (pdf.js `Util.transform`). */
function mul(m1: number[], m2: number[]): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ]
}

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
}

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

/** The pictures a page paints, each with its placement. */
async function pageDraws(page: PdfPage, pdfjs: PdfJsModule): Promise<Draw[]> {
  const { OPS, ImageKind } = pdfjs
  const ops = await page.getOperatorList({ intent: 'display', annotationMode: pdfjs.AnnotationMode.DISABLE })
  const draws: Draw[] = []
  let ctm: Matrix = [1, 0, 0, 1, 0, 0]
  const stack: Matrix[] = []
  const lookup = (id: unknown): Promise<unknown> => {
    if (typeof id !== 'string') return Promise.resolve(null)
    const objs = (id.startsWith('g_') ? page.commonObjs : page.objs) as unknown as Parameters<typeof objData>[0]
    return objData(objs, id, 5_000)
  }
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i] as unknown[]
    switch (fn) {
      case OPS.save:
        stack.push(ctm)
        break
      case OPS.restore:
        ctm = stack.pop() ?? ctm
        break
      case OPS.transform:
        if (Array.isArray(args) && args.length >= 6) ctm = mul(ctm, args as number[])
        break
      case OPS.paintFormXObjectBegin: {
        stack.push(ctm)
        const m = args?.[0]
        if (Array.isArray(m) || ArrayBuffer.isView(m)) ctm = mul(ctm, Array.from(m as ArrayLike<number>))
        break
      }
      case OPS.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm
        break
      case OPS.beginGroup: {
        stack.push(ctm)
        const m = (args?.[0] as { matrix?: number[] } | undefined)?.matrix
        if (m && m.length >= 6) ctm = mul(ctm, Array.from(m))
        break
      }
      case OPS.endGroup:
        ctm = stack.pop() ?? ctm
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        const raw = (fn === OPS.paintImageXObject ? await lookup(args?.[0]) : args?.[0]) as PdfImageData | null
        const pic = raw ? toGray(raw, ImageKind) : null
        if (pic) draws.push({ pic, mask: false, ctm })
        break
      }
      case OPS.paintImageMaskXObject: {
        let raw = args?.[0] as PdfImageData | null
        if (raw && typeof raw.data === 'string') raw = (await lookup(raw.data)) as PdfImageData | null
        const pic = raw ? maskToGray(raw) : null
        if (pic) draws.push({ pic, mask: true, ctm })
        break
      }
      default:
        break
    }
  }
  return draws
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
 * Lays a page's pictures onto one grey page in display orientation. Only the area the pictures
 * cover is laid out (margins outside every picture carry nothing to read). null when the page
 * paints no picture.
 */
export async function pagePicture(page: PdfPage, pdfjs: PdfJsModule, limits: PictureLimits = DEFAULT_PICTURE_LIMITS): Promise<PagePicture | null> {
  const draws = await pageDraws(page, pdfjs)
  if (draws.length === 0) return null
  const vp1 = page.getViewport({ scale: 1 })
  const pageArea = vp1.width * vp1.height

  // The scan's own resolution: the densest picture among those that cover a real part of the page.
  let density = 0
  for (const d of draws) {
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
