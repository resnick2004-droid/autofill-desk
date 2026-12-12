/**
 * Text of a viewed PDF through the page's own pdf.js viewer (electron/.../portal/fallback/
 * reactive-grounding.ts `extractPdfViaViewer`): the viewer has already downloaded and parsed the PDF,
 * so its text layer is read instead of re-downloading the file through the browser bridge. The start
 * returns at once ('started' or 'no-pdfjs'); the work stores its result on `window.__afPdfExtract`,
 * which the poll returns as JSON.
 */
import { collectShadowRoots } from './roots'

export interface PdfJsExtractArgs {
  /** The document's address, for `pdfjsLib.getDocument` when no viewer holds it */
  docUrl: string
}

const MAX_PAGES = 40
const MAX_CHARS = 60000

export function pdfJsExtractStart(args: PdfJsExtractArgs): string {
  const w: any = window
  const docUrl = args.docUrl
  w.__afPdfExtract = { status: 'running', text: '', pages: 0 }
  const roots = collectShadowRoots()
  let app: any = null
  let lib: any = null
  roots.forEach(function (root) {
    root.querySelectorAll('iframe').forEach(function (fr: any) {
      try {
        const fw = fr.contentWindow
        if (!app && fw && fw.PDFViewerApplication) app = fw.PDFViewerApplication
        if (!lib && fw && fw.pdfjsLib) lib = fw.pdfjsLib
      } catch (e) {}
    })
  })
  if (!app && w.PDFViewerApplication) app = w.PDFViewerApplication
  if (!lib && w.pdfjsLib) lib = w.pdfjsLib
  function waitForDoc(tries: number): Promise<any> {
    return new Promise(function (resolve) {
      ;(function check(n: number): void {
        if (app && app.pdfDocument) return resolve(app.pdfDocument)
        if (n <= 0) return resolve(null)
        setTimeout(function () {
          check(n - 1)
        }, 500)
      })(tries)
    })
  }
  waitForDoc(app ? 16 : 0)
    .then(function (doc) {
      if (doc) return doc
      if (lib && lib.getDocument) return lib.getDocument(docUrl).promise
      return null
    })
    .then(function (doc) {
      if (!doc) {
        w.__afPdfExtract = { status: 'error', error: app || lib ? 'pdf not loaded' : 'no pdf.js viewer', text: '' }
        return
      }
      const total = Math.min(doc.numPages || 0, MAX_PAGES)
      const parts: string[] = []
      let len = 0
      function page(i: number): void {
        if (i > total || len >= MAX_CHARS) {
          w.__afPdfExtract = { status: 'done', text: parts.join('\n\n').slice(0, MAX_CHARS), pages: doc.numPages || 0 }
          return
        }
        doc
          .getPage(i)
          .then(function (p: any) {
            return p.getTextContent()
          })
          .then(function (tc: any) {
            let line = (tc.items || [])
              .map(function (it: any) {
                return (it.str || '') + (it.hasEOL ? '\n' : ' ')
              })
              .join('')
            line = line.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
            if (line) {
              parts.push(line)
              len += line.length
            }
            page(i + 1)
          })
          .catch(function () {
            page(i + 1)
          })
      }
      page(1)
    })
    .catch(function (err) {
      w.__afPdfExtract = { status: 'error', error: String((err && err.message) || err).slice(0, 160), text: '' }
    })
  return app || lib ? 'started' : 'no-pdfjs'
}

export function pdfJsExtractPoll(): string {
  const r = (window as any).__afPdfExtract || { status: 'missing', text: '' }
  return JSON.stringify(r)
}
