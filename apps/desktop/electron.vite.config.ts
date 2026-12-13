import { cpSync, mkdirSync } from 'fs'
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

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@copilot/shared', 'pdfjs-dist', 'markdown-it', 'node-html-parser'] }), pdfjsInMain()],
    build: {
      outDir: 'out/main',
      rollupOptions: {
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

