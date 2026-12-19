import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

/**
 * pdf.js (portal/documents/document-reader.ts) is bundled into the main process (the packaged app ships no
 * node_modules). Two adjustments, both for pdf.js only:
 *  - its `import.meta.url` is left undefined, as in the esbuild test/script bundles, so it never
 *    loads its optional native canvas package (rendering only; text extraction does not use it);
 *  - its packed CMaps (needed for CJK fonts) are copied next to the bundle, `out/main/pdfjs-cmaps/`,
 *    and read from disk at run time — never fetched;
 *  - its JBIG2 / JPEG 2000 picture decoders (text recognition of scans, portal/documents/text-recognition.ts)
 *    are copied to `out/main/pdfjs-wasm/`, likewise read from disk.
 */
function pdfjsInMain(): Plugin {
  const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'))
  return {
    name: 'pdfjs-in-main',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]pdfjs-dist[\\/]/.test(id) || !code.includes('import.meta.url')) return null
      return { code: code.replaceAll('import.meta.url', 'undefined'), map: null }
    },
    writeBundle(options) {
      if (!options.dir) return
      cpSync(join(pdfjsDir, 'cmaps'), join(options.dir, 'pdfjs-cmaps'), { recursive: true })
      mkdirSync(join(options.dir, 'pdfjs-wasm'), { recursive: true })
      for (const f of ['jbig2.wasm', 'openjpeg.wasm']) cpSync(join(pdfjsDir, 'wasm', f), join(options.dir, 'pdfjs-wasm', f))
    }
  }
}

/**
 * Text recognition (portal/documents/text-recognition.ts) in a packaged app, which ships no
 * node_modules: the engine runs in worker threads from its own script and loads a WebAssembly
 * core and the English model from disk, so none of it can be folded into the bundle. The pieces it
 * loads are copied next to the bundle as they are and found there at run time:
 *  - `out/main/tess/node_modules/`: tesseract.js (its `src`), the cores of tesseract.js-core
 *    (plain, SIMD, relaxed SIMD, each full and LSTM-only; the engine picks one by what the processor has)
 *    and every package tesseract.js depends on, with what those depend on (the thread script loads
 *    them at its first line; a hand-kept list went stale against the engine's own);
 *  - `out/main/tessdata/eng.traineddata.gz`: the English model.
 * electron-builder.yml keeps both folders outside the archive (`asarUnpack`).
 */
/** Packages of the engine that are not copied whole: its own `src` and its cores are picked above; one only runs at install. */
const TESS_NOT_WHOLE = new Set(['tesseract.js', 'tesseract.js-core', 'opencollective-postinstall'])

/** The folder of an installed package, found as Node finds it from `from` (a package may hide its package.json from `require.resolve`). */
function packageDir(pkg: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', pkg)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    if (dirname(dir) === dir) return null
  }
}

/**
 * Copies a package and everything it depends on, each once, flat into `modules`: what the engine's
 * thread script loads at its first line is its whole dependency list, and in a packaged app there
 * is no other node_modules to fall back on. A dependency that is not installed (an optional one)
 * is left out.
 */
function copyWithDependencies(pkg: string, from: string, modules: string, done: Set<string>): void {
  if (done.has(pkg)) return
  const dir = packageDir(pkg, from)
  if (!dir) return
  done.add(pkg)
  if (!TESS_NOT_WHOLE.has(pkg)) cpSync(dir, join(modules, pkg), { recursive: true, filter: (src) => !src.slice(dir.length).split(/[\\/]/).includes('node_modules') })
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
  for (const dep of Object.keys(meta.dependencies || {})) copyWithDependencies(dep, dir, modules, done)
}

function tesseractBesideMain(): Plugin {
  return {
    name: 'tesseract-beside-main',
    writeBundle(options) {
      if (!options.dir) return
      const modules = join(options.dir, 'tess', 'node_modules')
      const libDir = packageDir('tesseract.js', __dirname)
      const coreDir = packageDir('tesseract.js-core', libDir || __dirname)
      const dataDir = packageDir('@tesseract.js-data/eng', __dirname)
      if (!libDir || !coreDir || !dataDir) throw new Error('text recognition: tesseract.js, tesseract.js-core or the English model is not installed')
      const lib = join(modules, 'tesseract.js')
      mkdirSync(lib, { recursive: true })
      cpSync(join(libDir, 'package.json'), join(lib, 'package.json'))
      cpSync(join(libDir, 'src'), join(lib, 'src'), { recursive: true })
      const core = join(modules, 'tesseract.js-core')
      mkdirSync(core, { recursive: true })
      cpSync(join(coreDir, 'package.json'), join(core, 'package.json'))
      // Every core with its WebAssembly file: which one the engine loads depends on the processor
      // and on the engine's own version (7.0 asks for the full cores even for LSTM-only work). Not
      // the `.wasm.js` copies: those are for places with no file to read
      for (const f of readdirSync(coreDir)) if (/^tesseract-core.*\.(js|wasm)$/.test(f) && !f.endsWith('.wasm.js')) cpSync(join(coreDir, f), join(core, f))
      copyWithDependencies('tesseract.js', __dirname, modules, new Set())
      mkdirSync(join(options.dir, 'tessdata'), { recursive: true })
      cpSync(join(dataDir, '4.0.0_best_int', 'eng.traineddata.gz'), join(options.dir, 'tessdata', 'eng.traineddata.gz'))
    }
  }
}

export default defineConfig({
  main: {
    // The packaged app ships no node_modules (electron-builder.yml): every package the main
    // process loads at run time is folded into the bundle here. One left out makes the packaged app
    // stop at its first line with a module-not-found alert, while the dev app runs fine; the
    // packaged `--self-check` (`npm run package:check`) is what shows it.
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          '@copilot/shared',
          'pdfjs-dist',
          'markdown-it',
          'node-html-parser',
          '@google/genai',
          'dotenv',
          'minisearch',
          'pptxgenjs',
          'echarts',
          'katex',
          '@citation-js/core',
          '@citation-js/plugin-csl',
          'write-good',
          'mathjs',
          'nerdamer',
          'exceljs',
          'roughjs',
          'pptx-automizer',
          'compromise',
          'text-readability',
          'ts-fsrs',
          '@open-spaced-repetition/srs-kit'
        ]
      }),
      pdfjsInMain(),
      tesseractBesideMain()
    ],
    build: {
      outDir: 'out/main',
      rollupOptions: {
        // Two optional speed-ups of the WebSocket library the Gemini client carries. They are not
        // installed, and the library asks for each inside a try and goes on without it. Left as
        // they are asked for, that is what happens; folded in, the dev build stops at its first
        // line ("Could not resolve bufferutil") and the packed build gets an empty stand-in
        external: ['bufferutil', 'utf-8-validate'],
        input: {
          index: resolve(__dirname, 'electron/main.ts'),
          // The page-picture thread of text recognition (portal/documents/text-recognition.ts finds
          // `out/main/ocr-pictures-worker.js` next to the bundle): scans are decoded off the main thread
          'ocr-pictures-worker': resolve(__dirname, 'electron/services/autofill/portal/documents/page-picture-worker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@copilot/shared'] })],
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/preload.ts'),
          autofill: resolve(__dirname, 'electron/preload-autofill.ts'),
          overlay: resolve(__dirname, 'electron/preload-overlay.ts')
        }
      }
    }
  },
  renderer: {
    root: '.',
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html'),
          autofill: resolve(__dirname, 'autofill.html'),
          overlay: resolve(__dirname, 'overlay.html')
        }
      }
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src')
      }
    },
    plugins: [react()]
  }
})

