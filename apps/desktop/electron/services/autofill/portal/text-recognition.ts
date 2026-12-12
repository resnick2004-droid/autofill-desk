/**
 * Local text recognition for scanned PDFs: pages that are pictures with no text layer come back as
 * text. Runs on the student's computer: free, no key, no model request, nothing downloaded.
 *
 * - Page pictures come from pdf.js itself, without a canvas: the page's drawing instructions
 *   (`getOperatorList`) are walked for the pictures it paints (JPEG, Flate, CCITT, and JBIG2 / JPEG
 *   2000 through pdf.js's own WebAssembly decoders, read from disk), each already decoded by pdf.js,
 *   and they are laid onto one grey page in display orientation (the page's /Rotate and every
 *   picture's placement applied) at about the scan's own resolution. Vector drawings and text-layer
 *   text are not drawn: the text layer is read by document-reader.ts, and a page that is only
 *   vector outlines of letters is not a scan. Repeated tiles (`…Repeat`, `…Group` operators, used
 *   for patterns and Type 3 glyphs) are skipped.
 * - Recognition is Tesseract (tesseract.js, WebAssembly, Apache-2.0) in a worker thread, with the
 *   English LSTM model shipped as an npm package (@tesseract.js-data/eng, `4.0.0_best_int`, 2.9 MB),
 *   read from disk. The thread is started on first need, reused for every later page and document,
 *   and stopped after a quiet spell, on cancel/timeout (a running page is not waited for: the thread
 *   is terminated), or by `shutdownTextRecognition()`.
 * - Never throws. Never logs page text.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import { join } from 'path'
import * as workerThreads from 'worker_threads'
import type { Worker as NodeWorker } from 'worker_threads'
import { findCMapDir, findWasmDir, loadPdfJs, LocalBinaryData, type PdfJsModule } from './pdfjs-node'

export interface RecognizedPdf {
  /** Index = page - 1; '' when the page was not recognised or had nothing readable. */
  pageTexts: string[]
  /** Pages that went through recognition (blank pages included). */
  pagesRecognized: number
  pagesTotal: number
  /** Why recognition stopped before every asked page was done; absent when all were done. */
  stoppedBy?: 'pages' | 'time' | 'cancel' | 'engine'
  /** Mean of the recogniser's own confidence (0–100) over pages that had ink. */
  meanConfidence?: number
  ms: number
}

/**
 * Measured on an Apple M-series laptop (Electron's Node, tesseract.js 7, relaxed-SIMD core): engine
 * start ≈ 0.4 s once; a page of ~150 words ≈ 0.6 s, a dense page of ~700 words ≈ 1.9 s; a 20-page
 * scan of light pages 11 s and a 50-page one 28 s, peak process memory ≈ 0.39 GB (≈ 0.1 GB with
 * pdf.js alone). A student laptop up to 3× slower still reads 60 light or ~30 dense pages within
 * the budget; past it the text read so far is kept (`stoppedBy: 'time'`).
 */
export const OCR_LIMITS = {
  /** Pages recognised per document at most (a long book chapter; a whole scanned book is cut here). */
  maxPages: 60,
  /** Wall-clock budget for one document (waiting for another document's turn included). */
  budgetMs: 180_000,
  /** One page (picture + recognition) at most; a stuck page stops the document with `time`. */
  pageMs: 45_000,
  /** Starting the engine (thread, WebAssembly core, language model). */
  startMs: 30_000,
  /** Opening the PDF for its pictures. */
  openMs: 30_000,
  /** Resolution the page is laid out at: the scan's own, kept within these bounds (dots per inch). */
  minDpi: 200,
  maxDpi: 300,
  /** Pixels of one laid-out page at most (≈ US Letter at 300 dpi is 8.4 M). */
  maxPagePixels: 12_000_000,
  /** A page whose share of dark pixels is below this is blank: not recognised (no engine cost). */
  minInkShare: 0.0005,
  /**
   * A page whose recognition confidence is below this is treated as nothing (photos, textures and
   * noise give low-confidence fragments; printed text, even a poor scan, scores well above).
   */
  minPageConfidence: 45,
  /** The engine thread is stopped after this long without work. */
  idleShutdownMs: 60_000
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Page pictures (pdf.js, no canvas)
// ─────────────────────────────────────────────────────────────────────────────────────────────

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

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<PdfJsModule['getDocument']>['promise']>['getPage']>>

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
export async function pagePicture(page: PdfPage, pdfjs: PdfJsModule): Promise<PagePicture | null> {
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
  let scale = Math.min(Math.max(density, OCR_LIMITS.minDpi / 72), OCR_LIMITS.maxDpi / 72)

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
  if (covered * scale * scale > OCR_LIMITS.maxPagePixels) scale = Math.sqrt(OCR_LIMITS.maxPagePixels / covered)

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
function toPgm(p: PagePicture): Buffer {
  const head = Buffer.from(`P5\n${p.width} ${p.height}\n255\n`, 'latin1')
  return Buffer.concat([head, Buffer.from(p.data.buffer, p.data.byteOffset, p.data.byteLength)])
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The engine
// ─────────────────────────────────────────────────────────────────────────────────────────────

type TesseractModule = typeof import('tesseract.js')
type TessWorker = Awaited<ReturnType<TesseractModule['createWorker']>>

interface Engine {
  worker: TessWorker
  thread: NodeWorker | null
  /** Settles when the thread exits or fails. */
  dead: Promise<void>
  isDead: boolean
}

/** The running engine, and the start in progress (at most one of each). */
let current: Engine | null = null
let starting: Promise<Engine | null> | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
/** Documents are recognised one at a time (one engine thread). */
let turn: Promise<void> = Promise.resolve()

/** Counters for tests and timing runs: what recognition has cost so far in this process. */
const counters = { documents: 0, engineStarts: 0, enginePages: 0, savedHits: 0 }
export function textRecognitionStats(): { documents: number; engineStarts: number; enginePages: number; savedHits: number } {
  return { ...counters }
}

/** The English model: shipped next to the bundle (`tessdata/`), else the npm package's folder. */
function findLanguageDir(): string | null {
  const file = 'eng.traineddata.gz'
  const candidates: string[] = [join(__dirname, 'tessdata'), join(__dirname, '..', 'tessdata')]
  try {
    candidates.push(join(require.resolve('@tesseract.js-data/eng/package.json'), '..', '4.0.0_best_int'))
  } catch {
    /* not resolvable */
  }
  candidates.push(join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int'))
  return candidates.find((d) => existsSync(join(d, file))) ?? null
}

/**
 * tesseract.js's thread script (its default path is relative to its own file, wrong in a bundle),
 * only when every package it loads at start can be found from it: a thread that fails while
 * loading would otherwise fail where nothing listens (see routeWorkerErrors).
 */
function findWorkerScript(): string | null {
  const rel = join('src', 'worker-script', 'node', 'index.js')
  const candidates: string[] = []
  try {
    candidates.push(join(require.resolve('tesseract.js/package.json'), '..', rel))
  } catch {
    /* not resolvable */
  }
  candidates.push(join(process.cwd(), 'node_modules', 'tesseract.js', rel))
  const script = candidates.find((p) => existsSync(p))
  if (!script) return null
  try {
    const from = createRequire(script)
    for (const dep of ['regenerator-runtime/runtime', 'is-url', 'bmp-js', 'wasm-feature-detect', 'tesseract.js-core/package.json']) from.resolve(dep)
  } catch {
    return null
  }
  return script
}

/**
 * tesseract.js sets `worker.onerror`, a browser Worker property that a Node worker thread does not
 * have, so a thread that fails while starting would emit an 'error' event with no listener — an
 * uncaught error in the app's main process. Giving Node's Worker that property (routing it to an
 * 'error' listener) makes tesseract.js's own start-up error path work. Done once; nothing is
 * changed when the property already exists.
 */
function routeWorkerErrors(): void {
  const proto = workerThreads.Worker.prototype as unknown as object
  if ('onerror' in proto) return
  Object.defineProperty(proto, 'onerror', {
    configurable: true,
    get: () => undefined,
    set(this: NodeWorker, fn: unknown) {
      if (typeof fn === 'function') this.on('error', fn as (e: Error) => void)
    }
  })
}

function settleWithin<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), Math.max(1, ms))
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(null)
      }
    )
  })
}

async function startEngine(): Promise<Engine | null> {
  const langPath = findLanguageDir()
  const workerPath = findWorkerScript()
  if (!langPath || !workerPath) return null
  counters.engineStarts++
  let T: TesseractModule
  try {
    const mod = (await import('tesseract.js')) as TesseractModule & { default?: TesseractModule }
    T = typeof mod.createWorker === 'function' ? mod : (mod.default as TesseractModule)
    if (!T || typeof T.createWorker !== 'function') return null
  } catch {
    return null
  }
  routeWorkerErrors()
  const creating = T.createWorker('eng', T.OEM.LSTM_ONLY, {
    workerPath,
    langPath,
    cacheMethod: 'none',
    gzip: true,
    logger: () => {},
    // Without a handler tesseract.js throws a failed job's error inside its message listener.
    errorHandler: () => {}
  })
  const worker = await settleWithin(creating, OCR_LIMITS.startMs)
  if (!worker) {
    // Never started in time: stop it if it ever does.
    creating.then((w) => w.terminate()).catch(() => {})
    return null
  }
  const thread = ((worker as unknown as { worker?: NodeWorker }).worker ?? null) as NodeWorker | null
  let markDead: () => void = () => {}
  const dead = new Promise<void>((resolve) => {
    markDead = resolve
  })
  const engine: Engine = { worker, thread, dead, isDead: false }
  const onGone = (): void => {
    engine.isDead = true
    markDead()
    if (current === engine) current = null
  }
  if (thread && typeof thread.on === 'function') {
    // A crashed thread (out of memory in WebAssembly) must not become an uncaught error.
    thread.on('error', onGone)
    thread.on('exit', onGone)
  }
  try {
    // Automatic page layout (columns, headings), not the library's single-block default; the
    // engine's own diagnostics ("Detected 132 diacritics") go nowhere instead of the app's stdout.
    const ok = await settleWithin(
      worker.setParameters({ tessedit_pageseg_mode: T.PSM.AUTO, debug_file: '/dev/null' }),
      OCR_LIMITS.startMs
    )
    if (!ok) throw new Error('setParameters')
  } catch {
    stopEngine(engine)
    return null
  }
  holdProcess(engine, false)
  return engine
}

function stopEngine(engine: Engine): void {
  engine.isDead = true
  if (current === engine) current = null
  try {
    void engine.worker.terminate().catch(() => {})
  } catch {
    /* already gone */
  }
}

/** The running engine, started on first need. A failed start is tried again next time, not cached. */
function getEngine(): Promise<Engine | null> {
  if (current && !current.isDead) return Promise.resolve(current)
  if (!starting) {
    starting = startEngine()
      .catch(() => null)
      .then((e) => {
        starting = null
        current = e
        return e
      })
  }
  return starting
}

/** Stops the engine now (and one being started, once it is up). */
async function killEngine(): Promise<void> {
  if (current) stopEngine(current)
  const s = starting
  if (s) {
    const e = await s
    if (e) stopEngine(e)
  }
}

/** The thread holds the process open only while it has work. */
function holdProcess(engine: Engine, hold: boolean): void {
  try {
    if (hold) engine.thread?.ref()
    else engine.thread?.unref()
  } catch {
    /* gone */
  }
}

function scheduleIdleStop(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    idleTimer = null
    void killEngine()
  }, OCR_LIMITS.idleShutdownMs)
  idleTimer.unref?.()
}

/** Stops the recognition engine (app quit, end of tests). Safe to call at any time, any number of times. */
export async function shutdownTextRecognition(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  await killEngine()
}

type PageOutcome = { kind: 'done'; text: string; confidence: number } | { kind: 'time' | 'cancel' | 'engine' }

async function recognizePicture(engine: Engine, pic: PagePicture, ms: number, signal: AbortSignal | undefined): Promise<PageOutcome> {
  if (engine.isDead) return { kind: 'engine' }
  counters.enginePages++
  let onAbort: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const stopped = new Promise<PageOutcome>((resolve) => {
    onAbort = () => resolve({ kind: 'cancel' })
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => resolve({ kind: 'time' }), Math.max(1, ms))
  })
  const gone = engine.dead.then((): PageOutcome => ({ kind: 'engine' }))
  const job = engine.worker
    .recognize(toPgm(pic), { user_defined_dpi: String(pic.dpi) } as never, { text: true })
    .then((r): PageOutcome => ({ kind: 'done', text: r.data.text || '', confidence: Number(r.data.confidence) || 0 }))
    .catch((): PageOutcome => ({ kind: 'engine' }))
  holdProcess(engine, true)
  const outcome = await Promise.race([job, stopped, gone])
  if (timer) clearTimeout(timer)
  if (onAbort) signal?.removeEventListener('abort', onAbort)
  // A page still running is not waited for: the thread is stopped and started afresh next time.
  if (outcome.kind !== 'done') stopEngine(engine)
  else holdProcess(engine, false)
  return outcome
}

/** Tidies recognised page text: trailing spaces, runs of blank lines, stray form feeds. */
function tidy(text: string): string {
  return text
    .replace(/\f/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Recognition of a PDF's pages
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Recognises the given pages (1-based) of a PDF. Pages are done in order, one at a time, yielding
 * to the event loop between them. Stops at `maxPages` pages, at `budgetMs`, or on `signal`, saying
 * why in `stoppedBy`. null only when the engine cannot start at all (pages with no picture or a
 * blank picture never start it).
 */
export async function recognizePdfPages(
  bytes: Buffer,
  pageNumbers: number[],
  opts: { signal?: AbortSignal; maxPages?: number; budgetMs?: number; onPage?: (done: number, of: number) => void } = {}
): Promise<RecognizedPdf | null> {
  const saved = savedResultPath(bytes, pageNumbers, opts.maxPages)
  if (saved) {
    const hit = readSavedResult(saved)
    if (hit) {
      counters.savedHits++
      return { ...hit, ms: 0 }
    }
  }
  const fresh = await recognizeNow(bytes, pageNumbers, opts)
  // Only a result that does not depend on this run's clock is saved: every asked page done, or
  // stopped at the page limit. One cut short by time, a cancel or the engine is done again.
  if (saved && fresh && (!fresh.stoppedBy || fresh.stoppedBy === 'pages')) writeSavedResult(saved, fresh)
  return fresh
}

/**
 * Saved results (off unless `AUTOFILL_OCR_CACHE_DIR` names a folder; the eval command sets it to a
 * private folder so a whole-set run does not recognise the same scans again each time). The app
 * itself does not need it: it saves a read document with the course. The file name is a hash of
 * the PDF's bytes, the pages asked for, the limits that shape the result and the engine version,
 * so a changed file, limit or engine is recognised afresh.
 */
const SAVED_RESULT_VERSION = 'tesseract.js-7.0.0/eng-1.0.0/r1'

function savedResultPath(bytes: Buffer, pageNumbers: number[], maxPages: number | undefined): string | null {
  const dir = process.env.AUTOFILL_OCR_CACHE_DIR
  if (!dir) return null
  const h = createHash('sha256')
  h.update(bytes)
  h.update(
    JSON.stringify({
      v: SAVED_RESULT_VERSION,
      pages: [...new Set(pageNumbers)].sort((a, b) => a - b),
      maxPages: Math.max(0, Math.floor(maxPages ?? OCR_LIMITS.maxPages)),
      minDpi: OCR_LIMITS.minDpi,
      maxDpi: OCR_LIMITS.maxDpi,
      maxPagePixels: OCR_LIMITS.maxPagePixels,
      minInkShare: OCR_LIMITS.minInkShare,
      minPageConfidence: OCR_LIMITS.minPageConfidence
    })
  )
  return join(dir, `${h.digest('hex')}.json`)
}

function readSavedResult(path: string): RecognizedPdf | null {
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as RecognizedPdf
    if (!Array.isArray(r.pageTexts) || !r.pageTexts.every((t) => typeof t === 'string')) return null
    if (typeof r.pagesRecognized !== 'number' || typeof r.pagesTotal !== 'number') return null
    return r
  } catch {
    return null
  }
}

function writeSavedResult(path: string, r: RecognizedPdf): void {
  try {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    // saving is an optimisation; the result is still returned
  }
}

async function recognizeNow(
  bytes: Buffer,
  pageNumbers: number[],
  opts: { signal?: AbortSignal; maxPages?: number; budgetMs?: number; onPage?: (done: number, of: number) => void } = {}
): Promise<RecognizedPdf | null> {
  const started = Date.now()
  counters.documents++
  const signal = opts.signal
  const maxPages = Math.max(0, Math.floor(opts.maxPages ?? OCR_LIMITS.maxPages))
  const budgetMs = Math.max(0, opts.budgetMs ?? OCR_LIMITS.budgetMs)
  const result: RecognizedPdf = { pageTexts: [], pagesRecognized: 0, pagesTotal: 0, ms: 0 }
  const finish = (r: RecognizedPdf | null): RecognizedPdf | null => {
    if (r) r.ms = Date.now() - started
    return r
  }
  const left = (): number => budgetMs - (Date.now() - started)

  // Wait for this document's turn.
  let release: () => void = () => {}
  const mine = new Promise<void>((resolve) => {
    release = resolve
  })
  const before = turn
  turn = before.then(() => mine)
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  try {
    const waited = await new Promise<'go' | 'cancel' | 'time'>((resolve) => {
      if (signal?.aborted) return resolve('cancel')
      const done = (v: 'go' | 'cancel' | 'time'): void => {
        clearTimeout(t)
        signal?.removeEventListener('abort', onAbort)
        resolve(v)
      }
      const onAbort = (): void => done('cancel')
      const t = setTimeout(() => done('time'), Math.max(1, left()))
      signal?.addEventListener('abort', onAbort, { once: true })
      void before.then(() => done('go'))
    })
    if (waited !== 'go') return finish({ ...result, stoppedBy: waited })
    return finish(await recognizeInTurn(bytes, pageNumbers, { signal, maxPages, left, onPage: opts.onPage, result }))
  } catch {
    return finish({ ...result, stoppedBy: 'engine' })
  } finally {
    release()
    scheduleIdleStop()
  }
}

async function recognizeInTurn(
  bytes: Buffer,
  pageNumbers: number[],
  o: { signal?: AbortSignal; maxPages: number; left: () => number; onPage?: (done: number, of: number) => void; result: RecognizedPdf }
): Promise<RecognizedPdf | null> {
  const { signal, result } = o
  let pdfjs: PdfJsModule
  try {
    pdfjs = await loadPdfJs()
  } catch {
    return { ...result, stoppedBy: 'engine' }
  }
  if (signal?.aborted) return { ...result, stoppedBy: 'cancel' }

  const data = new Uint8Array(bytes.length)
  data.set(bytes)
  const wasmDir = findWasmDir()
  const cMapDir = findCMapDir()
  const task = pdfjs.getDocument({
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

  const texts: string[] = []
  let confSum = 0
  let confPages = 0
  try {
    const doc = await settleWithin(task.promise, Math.min(OCR_LIMITS.openMs, Math.max(1, o.left())))
    if (!doc) return { ...result, stoppedBy: signal?.aborted ? 'cancel' : o.left() <= 0 ? 'time' : 'engine' }
    const total = doc.numPages
    for (let i = 0; i < total; i++) texts.push('')
    result.pagesTotal = total
    result.pageTexts = texts
    const pages = [...new Set(pageNumbers.filter((n) => Number.isInteger(n) && n >= 1 && n <= total))].sort((a, b) => a - b)
    const of = Math.min(pages.length, o.maxPages)
    for (const n of pages) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (signal?.aborted) return { ...result, stoppedBy: 'cancel' }
      if (result.pagesRecognized >= o.maxPages) return { ...result, stoppedBy: 'pages' }
      const pageLeft = Math.min(OCR_LIMITS.pageMs, o.left())
      if (pageLeft <= 0) return { ...result, stoppedBy: 'time' }
      const pageStarted = Date.now()

      let pic: PagePicture | null = null
      try {
        const page = await settleWithin(doc.getPage(n), pageLeft)
        if (page) {
          pic = await settleWithin(pagePicture(page, pdfjs), pageLeft)
          page.cleanup()
        }
      } catch {
        pic = null // one damaged page does not lose the rest
      }
      if (signal?.aborted) return { ...result, stoppedBy: 'cancel' }

      if (pic && pic.ink >= OCR_LIMITS.minInkShare) {
        const engine = await settleWithin(getEngine(), Math.min(OCR_LIMITS.startMs, Math.max(1, o.left())))
        if (!engine) {
          if (result.pagesRecognized === 0 && !signal?.aborted && o.left() > 0) return null
          return { ...result, stoppedBy: signal?.aborted ? 'cancel' : o.left() <= 0 ? 'time' : 'engine' }
        }
        const ms = Math.min(OCR_LIMITS.pageMs - (Date.now() - pageStarted), o.left())
        if (ms <= 0) return { ...result, stoppedBy: 'time' }
        const outcome = await recognizePicture(engine, pic, ms, signal)
        if (outcome.kind !== 'done') return { ...result, stoppedBy: outcome.kind }
        confSum += outcome.confidence
        confPages++
        result.meanConfidence = Math.round((confSum / confPages) * 10) / 10
        texts[n - 1] = outcome.confidence >= OCR_LIMITS.minPageConfidence ? tidy(outcome.text) : ''
      }
      result.pagesRecognized++
      o.onPage?.(result.pagesRecognized, of)
    }
    return result
  } finally {
    try {
      await settleWithin(task.destroy(), 5_000)
    } catch {
      /* already gone */
    }
  }
}
