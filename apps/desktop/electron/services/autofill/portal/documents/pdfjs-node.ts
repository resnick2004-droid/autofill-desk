/**
 * pdf.js in the main process (no DOM, no worker thread), shared by the document reader
 * (document-reader.ts, text) and text recognition (text-recognition.ts, page pictures).
 *
 * Everything pdf.js asks for is read from local files, never fetched: CMaps for CJK fonts, and —
 * for text recognition only — the WebAssembly decoders of JBIG2 and JPEG 2000 pictures (the two
 * formats black-and-white library scans and some scanners use; pdf.js decodes JPEG, Flate and
 * CCITT pictures in plain JavaScript).
 */
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

export type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs')

let pdfjsPromise: Promise<PdfJsModule> | null = null

/**
 * The flat (2D) part of the DOM's `DOMMatrix`, which Node has none of. pdf.js's worker code needs it
 * to turn a Type 3 font's bitmap glyph into an outline (`compileType3Glyph`: `new DOMMatrix()
 * .scaleSelf(…).translateSelf(…)`, then its a–f); without one every such glyph throws, pdf.js gives
 * the glyph an empty drawing, and a file drawn in bitmap fonts (old LaTeX exports) comes out as
 * blank pages. pdf.js's own stand-in is the @napi-rs/canvas package, which the packaged app does not
 * have: this one is put in place first, so the dev app, the tests and the packaged app all read the
 * same. Only what that worker code calls is here: pdf.js's canvas drawing needs much more, and
 * nothing in Node draws with it.
 */
class FlatDomMatrix {
  a = 1
  b = 0
  c = 0
  d = 1
  e = 0
  f = 0
  constructor(init?: ArrayLike<number>) {
    if (init && init.length >= 6) [this.a, this.b, this.c, this.d, this.e, this.f] = Array.from(init).slice(0, 6)
  }
  /** this × m: `m` applies first. */
  multiplySelf(m: FlatDomMatrix): this {
    const { a, b, c, d, e, f } = this
    this.a = a * m.a + c * m.b
    this.b = b * m.a + d * m.b
    this.c = a * m.c + c * m.d
    this.d = b * m.c + d * m.d
    this.e = a * m.e + c * m.f + e
    this.f = b * m.e + d * m.f + f
    return this
  }
  translateSelf(tx = 0, ty = 0): this {
    return this.multiplySelf(new FlatDomMatrix([1, 0, 0, 1, tx, ty]))
  }
  scaleSelf(sx = 1, sy = sx): this {
    return this.multiplySelf(new FlatDomMatrix([sx, 0, 0, sy, 0, 0]))
  }
}

/** Puts `FlatDomMatrix` in place as `DOMMatrix` when this runtime has none (Node, its worker threads). */
function ensureDomMatrix(): void {
  const g = globalThis as { DOMMatrix?: unknown }
  if (typeof g.DOMMatrix !== 'function') g.DOMMatrix = FlatDomMatrix
}

/**
 * Loads pdf.js once, in-process: the worker module is put on `globalThis.pdfjsWorker`, which pdf.js
 * uses as its same-thread ("fake") worker, so nothing is fetched or spawned. pdf.js prints a few
 * environment warnings at load (no canvas package for rendering — rendering is not used); they are
 * held back so the app log stays quiet. A `DOMMatrix` is put in place first (`ensureDomMatrix`).
 */
export function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const origLog = console.log
      const origWarn = console.warn
      const quiet = (orig: (...a: unknown[]) => void) => (...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].startsWith('Warning:')) return
        orig(...args)
      }
      console.log = quiet(origLog)
      console.warn = quiet(origWarn)
      ensureDomMatrix()
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
        // @ts-ignore -- the worker module ships without type declarations
        const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
        ;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker
        return pdfjs
      } finally {
        console.log = origLog
        console.warn = origWarn
      }
    })()
    pdfjsPromise.catch(() => {
      pdfjsPromise = null
    })
  }
  return pdfjsPromise
}

/**
 * A folder of pdf.js data files: next to the bundle (the build copies them, electron.vite.config.ts,
 * `out/main/<copied>/`; one up when this code sits in a chunk), else the package's own folder
 * (scripts and tests run from the repo). null when none holds `probe`.
 */
function findPdfjsDataDir(copied: string, packageSub: string, probe: string): string | null {
  const candidates: string[] = [join(__dirname, copied), join(__dirname, '..', copied)]
  try {
    candidates.push(join(require.resolve('pdfjs-dist/package.json'), '..', packageSub))
  } catch {
    /* not resolvable in a packaged app */
  }
  candidates.push(join(process.cwd(), 'node_modules', 'pdfjs-dist', packageSub))
  return candidates.find((d) => existsSync(join(d, probe))) ?? null
}

let cmapDirCache: string | null | undefined
/** Where pdf.js's packed CMaps are (needed only for CJK fonts that use a predefined CMap). */
export function findCMapDir(): string | null {
  if (cmapDirCache === undefined) cmapDirCache = findPdfjsDataDir('pdfjs-cmaps', 'cmaps', 'Adobe-Japan1-UCS2.bcmap')
  return cmapDirCache
}

let wasmDirCache: string | null | undefined
/** Where pdf.js's picture decoders (jbig2.wasm, openjpeg.wasm) are. */
export function findWasmDir(): string | null {
  if (wasmDirCache === undefined) wasmDirCache = findPdfjsDataDir('pdfjs-wasm', 'wasm', 'jbig2.wasm')
  return wasmDirCache
}

/** Decoder files pdf.js may ask for (`kind: 'wasmUrl'`). */
const WASM_FILES = new Set(['jbig2.wasm', 'openjpeg.wasm'])

/**
 * pdf.js asks this for CMaps and, when `useWasm` is on, picture decoders; standard font files and
 * everything else are refused (not needed for text or pictures). Reads local files only.
 */
export class LocalBinaryData {
  constructor(_opts: unknown) {}
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind === 'cMapUrl') {
      const dir = findCMapDir()
      if (dir && /^[\w.-]+$/.test(filename)) return new Uint8Array(readFileSync(join(dir, filename)))
    }
    if (kind === 'wasmUrl' && WASM_FILES.has(filename)) {
      const dir = findWasmDir()
      if (dir) return new Uint8Array(readFileSync(join(dir, filename)))
    }
    throw new Error(`${kind} data is not available (text extraction only)`)
  }
}
