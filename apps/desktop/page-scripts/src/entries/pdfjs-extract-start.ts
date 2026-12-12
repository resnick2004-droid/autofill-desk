/**
 * Entry: start reading a PDF's text through the page's pdf.js. Compiled to `PAGE_PDFJS_EXTRACT_START` and run as `<module>.run(<JSON args>)` by
 * `extractPdfViaViewer()` (portal/fallback/reactive-grounding.ts).
 */
import { pdfJsExtractStart, type PdfJsExtractArgs } from '../grounding/pdfjs-extract'

export function run(args: PdfJsExtractArgs): string {
  return pdfJsExtractStart(args)
}
