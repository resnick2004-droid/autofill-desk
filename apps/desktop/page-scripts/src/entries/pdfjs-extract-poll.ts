/**
 * Entry: the pdf.js read so far. Compiled to `PAGE_PDFJS_EXTRACT_POLL` and run as `<module>.run()` by
 * `extractPdfViaViewer()` (portal/fallback/reactive-grounding.ts).
 */
import { pdfJsExtractPoll } from '../grounding/pdfjs-extract'

export function run(): string {
  return pdfJsExtractPoll()
}
