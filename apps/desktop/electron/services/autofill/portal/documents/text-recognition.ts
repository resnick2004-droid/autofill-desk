/**
 * Local text recognition for scanned PDFs: pages that are pictures with no text layer come back as
 * text. Runs on the student's computer: free, no key, no model request, nothing downloaded.
 *
 * Nothing of it runs long in the app's main thread (measured: a 300 dpi page held that thread
 * 0.1–0.4 s at a time when everything ran there; see scripts/tests/ocr-responsiveness.test.ts):
 * - Page pictures (page-picture.ts: pdf.js decodes the page's pictures and they are laid onto one
 *   grey page) are made in the page-picture thread (page-picture-worker.ts), one page ahead of the
 *   recogniser. When that thread cannot be started (a bundle built without it) they are made in the
 *   calling thread, exactly as before; the picture, and so the text, is the same either way.
 * - Recognition is Tesseract (tesseract.js, WebAssembly, Apache-2.0) in its own worker threads, with
 *   the English LSTM model shipped as an npm package (@tesseract.js-data/eng, `4.0.0_best_int`,
 *   2.9 MB), read from disk. `OCR_LIMITS.engines` engines (chosen from the computer's cores and
 *   memory) are shared by every document being read: a free engine takes the next page of the next
 *   document in turn, so the pages of one document are recognised on several engines at once and a
 *   second document never waits for a long first one to finish. Each page's text is put back at its
 *   page number; the engine keeps nothing from one page to the next (each page is set, recognised
 *   and its settings restored; the LSTM engine has no adaptive classifier), so the text is the same
 *   as one engine reading the pages in order. Each engine is started on first need, reused, and
 *   stopped after a quiet spell, on cancel/timeout (a running page is not waited for: the thread is
 *   terminated), or by `shutdownTextRecognition()`.
 * - Results are saved (by the file's content and the engine version) so a scan is recognised once
 *   on this computer: see `configureSavedRecognition`.
 * - Never throws. Never logs page text.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import { availableParallelism, totalmem } from 'os'
import { join } from 'path'
import * as workerThreads from 'worker_threads'
import type { Worker as NodeWorker } from 'worker_threads'
import { openPicturePdf, pagePicture, toPgm, type PagePicture, type PictureLimits } from './page-picture'
import type { PictureReply, PictureRequest } from './page-picture-worker'
import { loadPdfJs } from './pdfjs-node'

export { pagePicture, type PagePicture } from './page-picture'

/** Engine time one document may use: the flat budget, or its pages' allowance when that is more. */
export function documentBudgetMs(pages: number): number {
  return Math.max(OCR_LIMITS.budgetMs, Math.max(0, Math.floor(pages)) * OCR_LIMITS.pageBudgetMs)
}

function safeParallelism(): number {
  try {
    return availableParallelism()
  } catch {
    return 1
  }
}

function safeTotalMemory(): number {
  try {
    return totalmem()
  } catch {
    return 0
  }
}

/** Memory one engine takes (thread, WebAssembly core, English model, one page's buffers). */
export const ENGINE_BYTES = 0.15 * 1024 ** 3
/** Engines at most: past four, a page waits on the single page-picture thread and memory bandwidth (measured). */
export const MAX_ENGINES = 4

/**
 * Engines for this computer: one core each is left to the app's main thread and the page-picture
 * thread, engines take at most an eighth of the memory, at most `MAX_ENGINES`, at least one.
 */
export function chooseEngineCount(cores: number, totalMemoryBytes: number): number {
  const byCores = Math.floor(cores) - 2
  const byMemory = totalMemoryBytes > 0 ? Math.floor(totalMemoryBytes / 8 / ENGINE_BYTES) : 1
  return Math.max(1, Math.min(MAX_ENGINES, byCores, byMemory))
}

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
  /** Served from the results saved on this computer by an earlier read (nothing recognised now). */
  fromSaved?: boolean
}

/**
 * Measured on an Apple M-series laptop (Electron's Node, tesseract.js 7, relaxed-SIMD core): engine
 * start ≈ 0.4 s once; a page of ~150 words ≈ 0.6 s, a dense page of ~700 words ≈ 1.9 s; a 20-page
 * scan of light pages 11 s and a 50-page one 28 s, peak process memory ≈ 0.39 GB (≈ 0.1 GB with
 * pdf.js alone). A student laptop up to 3× slower still reads 60 light or ~30 dense pages within
 * the budget (which grows with the pages, `documentBudgetMs`); past it the text read so far is
 * kept (`stoppedBy: 'time'`).
 */
export const OCR_LIMITS = {
  /** Pages recognised per document at most (a long book chapter; a whole scanned book is cut here). */
  maxPages: 60,
  /**
   * Engine time for one document: opening it, then for each page the time its own picture took to
   * make and its time on an engine, added up (so the same cut as one engine reading the pages in
   * order). Waiting is not counted: for an engine, or for a picture while the picture thread made
   * another document's.
   */
  budgetMs: 180_000,
  /**
   * Engine time allowed per page of the document, when that is more than `budgetMs`: the budget
   * grows with the pages to read (`documentBudgetMs`). Measured live 2026-12-12: with four engines
   * sharing the cores and one thread making the pictures, a page took 3–8 s of engine time, and a
   * flat 180 s cut a 27-page and an 88-page reading that one engine alone had read whole. A limit
   * on time decides how much of a reading the student's work rests on, so it is a guard against a
   * document that never ends, set far from real page times; the page limit is what bounds a
   * long document, the same on every computer.
   */
  pageBudgetMs: 20_000,
  /** Engines (threads, ≈ 0.15 GB each) shared by all documents: see `chooseEngineCount`. */
  engines: chooseEngineCount(safeParallelism(), safeTotalMemory()),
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

/**
 * One engine per slot; a slot recognises one page at a time, of whichever document's turn it is.
 * Each slot's engine is started on first need and reused for every later page.
 */
interface Slot {
  current: Engine | null
  starting: Promise<Engine | null> | null
  busy: boolean
  /** The document whose page is on it (while busy). */
  run?: DocRun | null
}
const slots: Slot[] = []

/** A page's picture and the time the picture took to make (its own work, not time spent queued). */
interface MadePicture {
  pic: PagePicture | null
  ms: number
  /**
   * Why there is no picture when the page itself may have one: `time`, it was not made within the
   * time it was given; `lost`, the page-picture thread stopped before answering (another page's
   * picture ran out of time and stopped it, or the thread failed), or its document was closed
   * first (a stopped read: nothing waits for the picture any more). Absent when the page has no
   * picture or is damaged: then it is read as a blank page.
   */
  cut?: 'time' | 'lost'
}

/**
 * A document being recognised. Its pages wait in page order. Pages are given out document by
 * document in turn (round robin), so a short document is never held behind a long one and one
 * document alone keeps every engine busy. Results are put back by page number.
 */
interface DocRun {
  /** Pages not yet given out, in page order. */
  pending: number[]
  /** Pages given out: their picture asked for, or on an engine. */
  inflight: number
  /** Set once: no page of this document is started after it. */
  stop: RecognizedPdf['stoppedBy'] | 'no-start' | null
  /** Asks for page n's picture now (page-picture thread); null when it is made on the engine's turn. */
  ask: (n: number) => Promise<MadePicture> | null
  runPage: (slot: Slot, job: PageJob) => Promise<void>
  /** A page ended or the document was stopped: the document checks whether it is finished. */
  wake: () => void
}
const runs: DocRun[] = []
let nextTurn = 0

/** A page given out: its picture is being made (or made) and it waits for a free engine. */
interface PageJob {
  run: DocRun
  n: number
  picture: Promise<MadePicture> | null
}
/**
 * Pages whose pictures are asked for, in the order engines will take them: one per engine. The
 * single page-picture thread makes them in that order while the engines recognise, so an engine
 * that frees up finds its next picture made or nearly made, whichever document it belongs to,
 * and no document's picture waits behind another document's pages read further ahead. At most
 * (engines × 2) page pictures are held at once (≈ 8.4 MB each at 300 dpi).
 */
const queued: PageJob[] = []
let idleTimer: ReturnType<typeof setTimeout> | null = null

/** Counters for tests and timing runs: what recognition has cost so far in this process. */
const counters = {
  documents: 0,
  engineStarts: 0,
  enginePages: 0,
  savedHits: 0,
  threadPictures: 0,
  mostAtOnce: 0,
  mostPagesAtOnce: 0,
  pictureWaitMs: 0,
  recognizeMs: 0,
  pictureMs: 0
}
export function textRecognitionStats(): {
  documents: number
  engineStarts: number
  enginePages: number
  savedHits: number
  /** Page pictures laid out in the page-picture thread (not in the calling thread). */
  threadPictures: number
  /** Most documents with a page on an engine at the same moment so far. */
  mostAtOnce: number
  /** Most pages on engines at the same moment so far. */
  mostPagesAtOnce: number
  /** Time engines held a page while its picture was still being made, added up. */
  pictureWaitMs: number
  /** Time engines spent recognising, added up. */
  recognizeMs: number
  /** Time the page-picture thread spent making pictures, added up. */
  pictureMs: number
} {
  return { ...counters }
}

function engineSlots(): number {
  return Math.max(1, Math.floor(OCR_LIMITS.engines))
}

/** A free slot, or null when every slot is busy. */
function freeSlot(): Slot | null {
  let slot = slots.find((s) => !s.busy)
  if (!slot && slots.length < engineSlots()) {
    slot = { current: null, starting: null, busy: false }
    slots.push(slot)
  }
  return slot ?? null
}

/** The next document whose turn it is and that has a page to give, or null. */
function nextRun(): DocRun | null {
  for (let i = 0; i < runs.length; i++) {
    const k = (nextTurn + i) % runs.length
    const r = runs[k]
    if (r.stop === null && r.pending.length > 0) {
      nextTurn = (k + 1) % runs.length
      return r
    }
  }
  return null
}

/** Pages of stopped documents leave the queue (their pictures are dropped). */
function dropStopped(): void {
  for (let i = queued.length - 1; i >= 0; i--) {
    const job = queued[i]
    if (job.run.stop === null) continue
    queued.splice(i, 1)
    job.run.inflight--
    job.run.wake()
  }
}

/** Keeps one picture asked for per engine, the next pages document by document in turn. */
function fillQueue(): void {
  while (queued.length < engineSlots()) {
    const run = nextRun()
    if (!run) return
    const n = run.pending.shift() as number
    run.inflight++
    queued.push({ run, n, picture: run.ask(n) })
  }
}

/** Gives free engines the queued pages in order, and asks for the next pictures. */
function pump(): void {
  for (;;) {
    dropStopped()
    fillQueue()
    if (queued.length === 0) return
    const slot = freeSlot()
    if (!slot) return
    const job = queued.shift() as PageJob
    const run = job.run
    slot.busy = true
    slot.run = run
    counters.mostPagesAtOnce = Math.max(counters.mostPagesAtOnce, slots.filter((s) => s.busy).length)
    counters.mostAtOnce = Math.max(counters.mostAtOnce, new Set(slots.filter((s) => s.busy).map((s) => s.run)).size)
    void run
      .runPage(slot, job)
      .catch(() => {
        if (run.stop === null) run.stop = 'engine'
      })
      .finally(() => {
        slot.busy = false
        slot.run = null
        run.inflight--
        // A slot beyond the current limit (lowered since it was made) is retired with its engine
        const i = slots.indexOf(slot)
        if (i >= engineSlots()) {
          slots.splice(i, 1)
          void killSlot(slot)
        }
        run.wake()
        pump()
      })
  }
}

/**
 * Where a file shipped next to the bundle can be: the bundle's own folder and its parent, each
 * first as it sits outside a packaged app's archive (`app.asar.unpacked`, electron-builder.yml
 * `asarUnpack`): a worker thread and a WebAssembly file are loaded from real files.
 */
export function besideBundle(from: string, ...parts: string[]): string[] {
  const out: string[] = []
  for (const base of [from, join(from, '..')]) {
    const outside = base.replace(/([\\/])app\.asar(?=[\\/]|$)/, '$1app.asar.unpacked')
    if (outside !== base) out.push(join(outside, ...parts))
    out.push(join(base, ...parts))
  }
  return out
}

/** The English model: shipped next to the bundle (`tessdata/`), else the npm package's folder. */
function findLanguageDir(): string | null {
  const file = 'eng.traineddata.gz'
  const candidates: string[] = besideBundle(__dirname, 'tessdata')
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
  // A packaged app ships no node_modules: the engine's own files sit next to the bundle
  // (`tess/node_modules/`, electron.vite.config.ts `tesseractBesideMain`)
  const candidates: string[] = besideBundle(__dirname, 'tess', 'node_modules', 'tesseract.js', rel)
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

/** Why the last engine that did not start did not ('' when none failed): for the self-check and the log, never the student. */
let lastStartFailure = ''

/** Why text recognition last failed to start, in a few words ('' when it has not failed). */
export function textRecognitionStartFailure(): string {
  return lastStartFailure
}

const errorWords = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 200)

async function startEngine(): Promise<Engine | null> {
  const langPath = findLanguageDir()
  const workerPath = findWorkerScript()
  if (!langPath || !workerPath) {
    lastStartFailure = !workerPath ? 'the engine\'s thread script was not found' : 'the English model was not found'
    return null
  }
  counters.engineStarts++
  let T: TesseractModule
  try {
    // Loaded from where its thread script was found, so the two are always the same copy (in a
    // packaged app the one next to the bundle: there is no other)
    let mod: (TesseractModule & { default?: TesseractModule }) | null = null
    try {
      mod = createRequire(workerPath)('tesseract.js') as TesseractModule & { default?: TesseractModule }
    } catch {
      mod = (await import('tesseract.js')) as TesseractModule & { default?: TesseractModule }
    }
    T = typeof mod.createWorker === 'function' ? mod : (mod.default as TesseractModule)
    if (!T || typeof T.createWorker !== 'function') {
      lastStartFailure = 'the engine\'s library loaded without its start function'
      return null
    }
  } catch (e) {
    lastStartFailure = `the engine's library could not be loaded (${errorWords(e)})`
    return null
  }
  routeWorkerErrors()
  let threadError = ''
  const creating = T.createWorker('eng', T.OEM.LSTM_ONLY, {
    workerPath,
    langPath,
    cacheMethod: 'none',
    gzip: true,
    logger: () => {},
    // Without a handler tesseract.js throws a failed job's error inside its message listener.
    errorHandler: (e: unknown) => {
      if (!threadError) threadError = errorWords(e)
    }
  })
  creating.catch((e: unknown) => {
    if (!threadError) threadError = errorWords(e)
  })
  const worker = await settleWithin(creating, OCR_LIMITS.startMs)
  if (!worker) {
    // Never started in time: stop it if it ever does.
    creating.then((w) => w.terminate()).catch(() => {})
    lastStartFailure = threadError ? `the engine's thread stopped (${threadError})` : 'the engine did not start in time'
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
    for (const s of slots) if (s.current === engine) s.current = null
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
    lastStartFailure = 'the engine started but did not take its settings'
    return null
  }
  holdProcess(engine, false)
  return engine
}

function stopEngine(engine: Engine): void {
  engine.isDead = true
  for (const s of slots) if (s.current === engine) s.current = null
  try {
    void engine.worker.terminate().catch(() => {})
  } catch {
    /* already gone */
  }
}

/** The slot's engine, started on first need. A failed start is tried again next time, not cached. */
function getEngine(slot: Slot): Promise<Engine | null> {
  if (slot.current && !slot.current.isDead) return Promise.resolve(slot.current)
  if (!slot.starting) {
    slot.starting = startEngine()
      .catch(() => null)
      .then((e) => {
        slot.starting = null
        slot.current = e
        return e
      })
  }
  return slot.starting
}

/** Stops a slot's engine now (and one being started, once it is up). */
async function killSlot(slot: Slot): Promise<void> {
  if (slot.current) stopEngine(slot.current)
  const s = slot.starting
  if (s) {
    const e = await s
    if (e) stopEngine(e)
  }
}

/** Stops every engine and the page-picture thread. */
async function killEngine(): Promise<void> {
  pictureThread?.stop()
  pictureThread = null
  await Promise.all(slots.map((s) => killSlot(s)))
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
  if (slots.some((s) => s.busy) || runs.length > 0 || queued.length > 0) {
    idleTimer = null
    return
  }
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
// Page pictures: in the page-picture thread when it can be started, else in this thread
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The page-picture thread's script, built next to the bundle (electron.vite.config.ts, test command). */
export const PICTURE_WORKER_FILE = 'ocr-pictures-worker.js'

function findPictureWorkerScript(): string | null {
  const candidates = besideBundle(__dirname, PICTURE_WORKER_FILE)
  return candidates.find((p) => existsSync(p)) ?? null
}

/** Tests only: false keeps pictures in the calling thread, true requires the thread, null is normal. */
let pictureThreadMode: boolean | null = null
export function setPictureThreadForTest(mode: boolean | null): void {
  pictureThreadMode = mode
  pictureThreadBroken = 0
}

/** Starts of the thread that died before answering anything; after two the thread is not tried again. */
let pictureThreadBroken = 0

type ThreadAnswer = PictureReply | 'gone'

class PictureThread {
  private readonly worker: NodeWorker
  private readonly pending = new Map<string, (r: ThreadAnswer) => void>()
  dead = false
  answered = false

  constructor(script: string) {
    this.worker = new workerThreads.Worker(script)
    this.worker.unref()
    this.worker.on('message', (m: PictureReply) => {
      this.answered = true
      const key = m.op === 'picture' ? `p:${m.id}:${m.req}` : `o:${m.id}`
      const done = this.pending.get(key)
      this.pending.delete(key)
      this.holdProcess()
      done?.(m)
    })
    // A thread that fails (a decoder out of memory) must not become an uncaught error
    this.worker.on('error', () => this.gone())
    this.worker.on('exit', () => this.gone())
  }

  /** The thread holds the process open only while an answer is awaited. */
  private holdProcess(): void {
    try {
      if (this.pending.size > 0) this.worker.ref()
      else this.worker.unref()
    } catch {
      /* gone */
    }
  }

  private gone(): void {
    if (this.dead) return
    this.dead = true
    if (!this.answered) pictureThreadBroken++
    if (pictureThread === this) pictureThread = null
    const waiting = [...this.pending.values()]
    this.pending.clear()
    for (const done of waiting) done('gone')
  }

  request(msg: PictureRequest, key: string, transfer: ArrayBuffer[] = []): Promise<ThreadAnswer> {
    if (this.dead) return Promise.resolve('gone')
    return new Promise((resolve) => {
      this.pending.set(key, resolve)
      this.holdProcess()
      try {
        this.worker.postMessage(msg, transfer)
      } catch {
        this.pending.delete(key)
        resolve('gone')
      }
    })
  }

  post(msg: PictureRequest): void {
    if (this.dead) return
    try {
      this.worker.postMessage(msg)
    } catch {
      /* gone */
    }
  }

  stop(): void {
    void this.worker.terminate().catch(() => undefined)
    this.gone()
  }
}

let pictureThread: PictureThread | null = null

function getPictureThread(): PictureThread | null {
  if (pictureThreadMode === false || (pictureThreadMode === null && pictureThreadBroken >= 2)) return null
  if (pictureThread && !pictureThread.dead) return pictureThread
  const script = findPictureWorkerScript()
  if (!script) return null
  try {
    pictureThread = new PictureThread(script)
  } catch {
    pictureThread = null
  }
  return pictureThread
}

/** An open PDF that gives its page pictures. */
interface PictureDoc {
  pages: number
  /** True when the pictures are made in the page-picture thread (then the next page can be asked early). */
  offThread: boolean
  /**
   * The page's picture (null when it has none, is damaged, or took longer than `ms`) and the time
   * it took to make: the thread's own work for it, or this thread's time making it.
   */
  picture(n: number, ms: number): Promise<MadePicture>
  close(): Promise<void>
}

let nextDocId = 0
let nextRequestId = 0

function pictureLimits(): PictureLimits {
  return { minDpi: OCR_LIMITS.minDpi, maxDpi: OCR_LIMITS.maxDpi, maxPagePixels: OCR_LIMITS.maxPagePixels }
}

/**
 * The PDF opened in the page-picture thread. 'no-thread' when the thread cannot be had (the caller
 * then makes the pictures itself); null when the PDF did not open in time or at all.
 */
async function openInThread(bytes: Buffer, ms: number, text: boolean): Promise<PictureDoc | null | 'no-thread'> {
  let thread: PictureThread | null = null
  let id = 0
  let pages = 0
  // A wait that runs out of time stops the shared thread. Closing the document ends its waits:
  // pictures of a stopped read are asked ahead and may still be being made, and a deadline left
  // running would stop the thread later under the next document's open or picture, which then
  // came back with no pages.
  let closed = false
  const waits = new Set<() => void>()
  /** The thread's answer, 'timeout' once `ms` have passed, or 'closed' once the document is closed. */
  const answer = <T>(p: Promise<T>, ms: number): Promise<T | 'timeout' | 'closed'> => {
    if (closed) return Promise.resolve('closed')
    return new Promise((resolve) => {
      const end = (v: T | 'timeout' | 'closed'): void => {
        clearTimeout(timer)
        waits.delete(onClose)
        resolve(v)
      }
      const onClose = (): void => end('closed')
      const timer = setTimeout(() => end('timeout'), Math.max(1, ms))
      waits.add(onClose)
      p.then(end, () => end('timeout'))
    })
  }
  /** Opens (or opens again, after the thread was stopped) the document in the thread. */
  const ensureOpen = async (wait: number): Promise<'ok' | 'failed' | 'timeout' | 'no-thread' | 'closed'> => {
    if (thread && !thread.dead && id) return 'ok'
    const t = getPictureThread()
    if (!t) return 'no-thread'
    const myId = ++nextDocId
    const copy = new Uint8Array(bytes)
    const r = await answer(t.request({ op: 'open', id: myId, bytes: copy }, `o:${myId}`, [copy.buffer as ArrayBuffer]), wait)
    if (r === 'closed') {
      // The thread answers in order: this close follows the open still waiting there
      t.post({ op: 'close', id: myId })
      return 'closed'
    }
    if (r === 'timeout') {
      // A PDF that holds the thread holds every document behind it: the thread is stopped
      t.stop()
      return 'timeout'
    }
    if (r === 'gone') return t.answered ? 'failed' : 'no-thread'
    if (r.op !== 'opened') return 'failed'
    thread = t
    id = myId
    pages = r.pages
    return 'ok'
  }
  const first = await ensureOpen(ms)
  if (first === 'no-thread') return 'no-thread'
  if (first !== 'ok') return null
  return {
    pages,
    offThread: true,
    picture: async (n, pageMs) => {
      const started = Date.now()
      const open = await ensureOpen(Math.min(OCR_LIMITS.openMs, pageMs))
      if (open !== 'ok' || !thread) {
        const cut = open === 'timeout' ? 'time' : open === 'failed' ? undefined : 'lost'
        return { pic: null, ms: Date.now() - started, ...(cut ? { cut } : {}) }
      }
      const req = ++nextRequestId
      const r = await answer(thread.request({ op: 'picture', id, req, n, limits: pictureLimits(), text }, `p:${id}:${req}`), Math.max(1, pageMs - (Date.now() - started)))
      if (r === 'closed') return { pic: null, ms: 0, cut: 'lost' }
      if (r === 'timeout') {
        // A picture that holds the thread this long is this document's cost
        thread.stop()
        return { pic: null, ms: Date.now() - started, cut: 'time' }
      }
      if (r === 'gone') return { pic: null, ms: 0, cut: 'lost' }
      if (r.op !== 'picture') return { pic: null, ms: 0 }
      counters.pictureMs += r.ms || 0
      if (!r.pic) return { pic: null, ms: r.ms || 0 }
      counters.threadPictures++
      return { pic: r.pic, ms: r.ms || 0 }
    },
    close: async () => {
      closed = true
      for (const end of [...waits]) end()
      if (thread && id) thread.post({ op: 'close', id })
    }
  }
}

/** The PDF opened in this thread (pdf.js's same-thread worker): the way pictures were made before the thread. */
async function openHere(bytes: Buffer, ms: number, text: boolean): Promise<PictureDoc | null> {
  const pdfjs = await loadPdfJs()
  const task = openPicturePdf(pdfjs, bytes)
  const destroy = async (): Promise<void> => {
    try {
      await settleWithin(task.destroy(), 5_000)
    } catch {
      /* already gone */
    }
  }
  const doc = await settleWithin(task.promise, ms)
  if (!doc) {
    await destroy()
    return null
  }
  return {
    pages: doc.numPages,
    offThread: false,
    picture: async (n, pageMs) => {
      const started = Date.now()
      // settleWithin gives null for a damaged page too; only one that used up its time is cut short
      const late = (): { cut?: 'time' } => (Date.now() - started >= pageMs ? { cut: 'time' } : {})
      try {
        const page = await settleWithin(doc.getPage(n), pageMs)
        if (!page) return { pic: null, ms: Date.now() - started, ...late() }
        const pic = await settleWithin(pagePicture(page, pdfjs, pictureLimits(), { text }), pageMs)
        page.cleanup()
        return { pic, ms: Date.now() - started, ...(pic ? {} : late()) }
      } catch {
        return { pic: null, ms: Date.now() - started } // one damaged page does not lose the rest
      }
    },
    close: destroy
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Recognition of a PDF's pages
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface RecognizeOptions {
  signal?: AbortSignal
  maxPages?: number
  budgetMs?: number
  /** After each page: pages done of the pages that will be done (counts up by one, whatever page ended). */
  onPage?: (done: number, of: number) => void
  /** Once, when recognition of this document really begins (not for a saved result): pages it will do. */
  onStart?: (of: number) => void
  /**
   * Draw each page's text into its picture as well (page-picture.ts): for a file whose text layer
   * no font could decode, so that its pages are read as they look. Off for a scan, whose text layer
   * is read as text.
   */
  drawText?: boolean
}

/**
 * Recognises the given pages (1-based) of a PDF. The first `maxPages` asked pages are shared out
 * to the engines with other documents' pages and their texts put back by page number (the same
 * text as one engine reading them in order). Stops at `maxPages` pages, at `budgetMs` of engine
 * time, or on `signal`, saying why in `stoppedBy`; pages finished by then are kept. null only when the engine cannot start at all (pages with no
 * picture or a blank picture never start it).
 */
export async function recognizePdfPages(bytes: Buffer, pageNumbers: number[], opts: RecognizeOptions = {}): Promise<RecognizedPdf | null> {
  const saved = savedResultPath(bytes, pageNumbers, opts.maxPages, opts.drawText === true)
  if (saved) {
    const hit = readSavedResult(saved.path)
    if (hit) {
      counters.savedHits++
      if (saved.capBytes !== null) touch(saved.path)
      return { ...hit, ms: 0, fromSaved: true }
    }
  }
  const fresh = await recognizeNow(bytes, pageNumbers, opts)
  // Only a result that does not depend on this run's clock is saved: every asked page done, or
  // stopped at the page limit. One cut short by time, a cancel or the engine is done again.
  if (saved && fresh && (!fresh.stoppedBy || fresh.stoppedBy === 'pages')) {
    writeSavedResult(saved.path, fresh)
    if (saved.capBytes !== null) pruneSavedResults(saved.dir, saved.capBytes)
  }
  return fresh
}

/**
 * Saved results. The app keeps them by default in a folder under its own data folder
 * (`configureSavedRecognition`, called at start by main.ts), at most `OCR_SAVED_RESULTS_MAX_BYTES`;
 * past that the results used least recently go first. `AUTOFILL_OCR_CACHE_DIR` names another folder
 * instead, kept whole (the eval command sets it to a private folder so a whole-set run does not
 * recognise the same scans again each time). Nothing is saved when neither is set (tests). The file
 * name is a hash of the PDF's bytes, the pages asked for, the limits that shape the result and the
 * engine version, so a changed file, limit or engine is recognised afresh. Only recognised text
 * and counts are written, only there; nothing of it is logged.
 */
const SAVED_RESULT_VERSION = 'tesseract.js-7.0.0/eng-1.0.0/r1'

/** Size of the app's saved-results folder at most (a 60-page dense scan's result is ≈ 0.2 MB). */
export const OCR_SAVED_RESULTS_MAX_BYTES = 256 * 1024 * 1024

let savedDefault: { dir: string; capBytes: number } | null = null

/** Where the app keeps saved results (null: nowhere). `AUTOFILL_OCR_CACHE_DIR`, when set, wins. */
export function configureSavedRecognition(opts: { dir: string | null; maxBytes?: number }): void {
  savedDefault = opts.dir ? { dir: opts.dir, capBytes: Math.max(0, opts.maxBytes ?? OCR_SAVED_RESULTS_MAX_BYTES) } : null
}

function savedResultPath(
  bytes: Buffer,
  pageNumbers: number[],
  maxPages: number | undefined,
  drawText: boolean
): { path: string; dir: string; capBytes: number | null } | null {
  const envDir = process.env.AUTOFILL_OCR_CACHE_DIR
  const where = envDir ? { dir: envDir, capBytes: null } : savedDefault
  if (!where) return null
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
      minPageConfidence: OCR_LIMITS.minPageConfidence,
      // Named only when set: a scan's picture is the same as before drawn text existed, so its saved
      // result keeps its name, while a file read before with its text left out is read again
      ...(drawText ? { drawText } : {})
    })
  )
  return { path: join(where.dir, `${h.digest('hex')}.json`), dir: where.dir, capBytes: where.capBytes }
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

/** A saved result just used: its time is now, so the ones used least recently are pruned first. */
function touch(path: string): void {
  try {
    const now = new Date()
    utimesSync(path, now, now)
  } catch {
    /* gone meanwhile */
  }
}

/** Removes the results used least recently until the folder holds at most `capBytes`. */
export function pruneSavedResults(dir: string, capBytes: number): number {
  let removed = 0
  try {
    const files = readdirSync(dir)
      .filter((f) => /^[0-9a-f]{64}\.json$/.test(f))
      .map((f) => {
        try {
          const s = statSync(join(dir, f))
          return { path: join(dir, f), size: s.size, at: s.mtimeMs }
        } catch {
          return null
        }
      })
      .filter((x): x is { path: string; size: number; at: number } => x !== null)
    let total = files.reduce((sum, f) => sum + f.size, 0)
    if (total <= capBytes) return 0
    files.sort((a, b) => a.at - b.at || (a.path < b.path ? -1 : 1))
    for (const f of files) {
      if (total <= capBytes) break
      try {
        unlinkSync(f.path)
        total -= f.size
        removed++
      } catch {
        /* gone meanwhile */
      }
    }
  } catch {
    /* no folder yet */
  }
  return removed
}

async function recognizeNow(bytes: Buffer, pageNumbers: number[], opts: RecognizeOptions = {}): Promise<RecognizedPdf | null> {
  const started = Date.now()
  counters.documents++
  const signal = opts.signal
  const maxPages = Math.max(0, Math.floor(opts.maxPages ?? OCR_LIMITS.maxPages))
  let budgetMs = Math.max(0, opts.budgetMs ?? OCR_LIMITS.budgetMs)
  const result: RecognizedPdf = { pageTexts: [], pagesRecognized: 0, pagesTotal: 0, ms: 0 }
  const finish = (r: RecognizedPdf | null): RecognizedPdf | null => {
    if (r) r.ms = Date.now() - started
    return r
  }

  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  if (signal?.aborted) return finish({ ...result, stoppedBy: 'cancel' })

  // The budget is the work this document has cost: opening it, each page's picture (the thread's
  // own time making it) and each page's time on an engine, added up (pages on several engines at
  // once each count). A document read on four engines is cut where a one-engine read would be, and
  // time spent queued behind other documents' pictures or pages is never counted.
  let spent = 0
  const onEngine = new Map<number, number>()
  const left = (): number => {
    let used = spent
    const now = Date.now()
    for (const t of onEngine.values()) used += now - t
    return budgetMs - used
  }

  let doc: PictureDoc | null
  const openStarted = Date.now()
  try {
    const openMs = Math.min(OCR_LIMITS.openMs, Math.max(1, budgetMs))
    const text = opts.drawText === true
    const inThread = await openInThread(bytes, openMs, text)
    doc = inThread === 'no-thread' ? (pictureThreadMode === true ? null : await openHere(bytes, openMs, text)) : inThread
  } catch {
    doc = null
  }
  spent += Date.now() - openStarted
  if (!doc) {
    scheduleIdleStop()
    return finish({ ...result, stoppedBy: signal?.aborted ? 'cancel' : left() <= 0 ? 'time' : 'engine' })
  }
  const pdf = doc

  let run: DocRun | null = null
  let onAbort: (() => void) | null = null
  try {
    const total = pdf.pages
    const texts: string[] = []
    for (let i = 0; i < total; i++) texts.push('')
    result.pagesTotal = total
    result.pageTexts = texts
    const pages = [...new Set(pageNumbers.filter((n) => Number.isInteger(n) && n >= 1 && n <= total))].sort((a, b) => a - b)
    const work = pages.slice(0, maxPages)
    const of = work.length
    // Unless the caller set one, the budget follows the pages that will be read
    if (opts.budgetMs === undefined) budgetMs = documentBudgetMs(of)
    if (of > 0) opts.onStart?.(of)

    const confidence = new Map<number, number>()
    let done = 0
    let lost = 0
    const setStop = (why: NonNullable<DocRun['stop']>): void => {
      if (r.stop === null) r.stop = why
    }

    const runPage = async (slot: Slot, job: PageJob): Promise<void> => {
      const n = job.n
      let engineFrom = 0
      try {
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (signal?.aborted) return setStop('cancel')
        const pageLeft = Math.min(OCR_LIMITS.pageMs, left())
        if (pageLeft <= 0) return setStop('time')
        const waitStarted = Date.now()
        const made = await settleWithin(job.picture ?? pdf.picture(n, pageLeft), pageLeft + 1_000)
        counters.pictureWaitMs += Date.now() - waitStarted
        const pictureMs = made ? made.ms : Date.now() - waitStarted
        spent += pictureMs
        if (signal?.aborted) return setStop('cancel')
        // A page whose picture was not made is not a blank page: one out of time stops the document
        // as a page stuck on an engine does, and one lost with the picture thread is left unread
        if (!made || made.cut === 'time') return setStop('time')
        if (made.cut === 'lost') {
          lost++
          return
        }
        let pic = made.pic
        engineFrom = Date.now()
        onEngine.set(n, engineFrom)
        if (pic && pic.ink >= OCR_LIMITS.minInkShare) {
          const engine = await settleWithin(getEngine(slot), Math.min(OCR_LIMITS.startMs, Math.max(1, left())))
          if (!engine) return setStop(signal?.aborted ? 'cancel' : left() <= 0 ? 'time' : 'no-start')
          const ms = Math.min(OCR_LIMITS.pageMs - pictureMs - (Date.now() - engineFrom), left())
          if (ms <= 0) return setStop('time')
          const recStarted = Date.now()
          const outcome = await recognizePicture(engine, pic, ms, signal)
          counters.recognizeMs += Date.now() - recStarted
          pic = null
          if (outcome.kind !== 'done') return setStop(outcome.kind)
          confidence.set(n, outcome.confidence)
          texts[n - 1] = outcome.confidence >= OCR_LIMITS.minPageConfidence ? tidy(outcome.text) : ''
        }
        // Pages can end out of order: the count still goes up by one each time
        done++
        result.pagesRecognized = done
        opts.onPage?.(done, of)
      } finally {
        onEngine.delete(n)
        if (engineFrom) spent += Date.now() - engineFrom
      }
    }

    // In the thread, a page's picture is asked for when the page is given out, before an engine
    // is free for it; made here, it is made on the engine's turn
    const ask = (n: number): Promise<MadePicture> | null => (pdf.offThread ? pdf.picture(n, Math.min(OCR_LIMITS.pageMs, Math.max(1, left()))) : null)

    let wakeUp: () => void = () => {}
    const r: DocRun = { pending: [...work], inflight: 0, stop: null, ask, runPage, wake: () => wakeUp() }
    run = r
    const finished = new Promise<void>((resolve) => {
      wakeUp = () => {
        if (r.inflight === 0 && (r.stop !== null || r.pending.length === 0)) resolve()
      }
    })
    onAbort = () => {
      setStop('cancel')
      pump()
      r.wake()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    runs.push(r)
    pump()
    r.wake()
    await finished

    // The mean confidence is added up in page order, as a one-engine read in order adds it
    let confSum = 0
    let confPages = 0
    for (const n of work) {
      const c = confidence.get(n)
      if (c === undefined) continue
      confSum += c
      confPages++
    }
    if (confPages > 0) result.meanConfidence = Math.round((confSum / confPages) * 10) / 10

    if (r.stop === 'no-start') return finish(done === 0 ? null : { ...result, stoppedBy: 'engine' })
    if (r.stop) return finish({ ...result, stoppedBy: r.stop })
    // A lost page sets no stop itself: when this document's own picture ran out of time and stopped
    // the thread, the other pages are lost first and that page says `time` a moment later
    if (lost > 0) return finish({ ...result, stoppedBy: 'engine' })
    if (pages.length > maxPages) return finish({ ...result, stoppedBy: 'pages' })
    return finish(result)
  } catch {
    return finish({ ...result, stoppedBy: 'engine' })
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    if (run) {
      const i = runs.indexOf(run)
      if (i >= 0) runs.splice(i, 1)
    }
    await pdf.close()
    scheduleIdleStop()
  }
}
