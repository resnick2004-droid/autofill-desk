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
 * Loads pdf.js once, in-process: the worker module is put on `globalThis.pdfjsWorker`, which pdf.js
 * uses as its same-thread ("fake") worker, so nothing is fetched or spawned. pdf.js prints a few
 * environment warnings at load (no canvas package for rendering — rendering is not used); they are
 * held back so the app log stays quiet.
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
