/**
 * The cheat sheet as files (PLAN.md S4): a one-page `.pdf` and an editable `.docx`, written to
 * `<dir>/<name>.pdf|.docx` (never over a sheet saved before). The page count of the PDF is checked, not hoped for: a sheet that
 * runs onto a second page is built again with less on it.
 *
 * The PDF needs the app's own hidden window (portal/deliver/pdf-exporter.ts); where there is none
 * (a plain Node test) only the Word file is written.
 */
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { buildDocxBuffer, type DeliverableBlueprint } from '../deliver/deliverable-engine'
import { renderHtmlToPdfBuffer } from '../deliver/pdf-exporter'
import { cheatSheetHtml, cheatSheetOutline, CHEAT_SHEET_MAX_CHARS, type CheatSheet } from './study-engine'

/** Pages of a PDF this app printed (its page objects are written plainly); 0 when none is found. */
export function pdfPageCount(pdf: Buffer): number {
  const found = pdf.toString('latin1').match(/\/Type\s*\/Page(?![A-Za-z])/g)
  return found ? found.length : 0
}

/** How often a sheet too long for its page is built again, shorter by the pages it ran to (15% at least). */
export const CHEAT_SHEET_FIT_TRIES = 5

/** The sheet as a Word file: the same headings and lines, with the sources listed at the end. */
export function cheatSheetDocx(sheet: CheatSheet): Buffer {
  const bp: DeliverableBlueprint = {
    title: sheet.title,
    subtitle: sheet.course,
    kind: 'study-guide',
    slides: [],
    sections: cheatSheetOutline(sheet),
    citations: sheet.sources.map((s, i) => `[${i + 1}] ${s}`),
    humanStepsRemaining: []
  }
  return buildDocxBuffer(bp)
}

/** A file name with nothing a folder path or a file system objects to. */
export const safeSheetName = (name: string): string =>
  (name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .slice(0, 90)
    .replace(/[.\s]+$/, '') || 'Cheat sheet'

export interface CheatSheetFiles {
  /** The sheet as it was written (the shortened one when the first did not fit its page). */
  sheet: CheatSheet
  pdfPath?: string
  docxPath?: string
  /** Pages of the PDF: 1 unless the sheet could not be made to fit; absent when they could not be counted. */
  pages?: number
}

/**
 * Builds the sheet, fits it on one page and writes both files. `build(maxChars)` makes the sheet
 * for a size (portal/study/study-engine.ts `buildCheatSheet`). A sheet with nothing on it writes
 * no file. Never throws: a file that could not be written is left out of the result.
 */
export async function exportCheatSheet(p: {
  build: (maxChars: number) => CheatSheet
  dir: string
  name: string
  renderPdf?: (html: string) => Promise<Buffer | null>
}): Promise<CheatSheetFiles> {
  const render = p.renderPdf ?? ((html: string) => renderHtmlToPdfBuffer(html))
  let maxChars = CHEAT_SHEET_MAX_CHARS
  let sheet = p.build(maxChars)
  if (sheet.sections.length === 0) return { sheet }
  let pdf: Buffer | null = null
  let pages = 0
  for (let attempt = 0; attempt < CHEAT_SHEET_FIT_TRIES; attempt++) {
    try {
      pdf = await render(cheatSheetHtml(sheet))
    } catch {
      pdf = null
    }
    if (!pdf) break
    pages = pdfPageCount(pdf)
    if (pages <= 1 || attempt === CHEAT_SHEET_FIT_TRIES - 1) break
    maxChars = Math.floor(maxChars * Math.min(0.85, 0.95 / pages))
    sheet = p.build(maxChars)
  }
  const out: CheatSheetFiles = { sheet }
  try {
    mkdirSync(p.dir, { recursive: true })
  } catch {
    return out
  }
  // A sheet saved before is kept (the student may have written on the Word file): this one gets a number
  const name = safeSheetName(p.name)
  let base = join(p.dir, name)
  const taken = (): boolean => existsSync(`${base}.pdf`) || existsSync(`${base}.docx`)
  for (let n = 2; n < 1000 && taken(); n++) base = join(p.dir, `${name} (${n})`)
  if (taken()) return out
  if (pdf) {
    try {
      writeFileSync(`${base}.pdf`, pdf)
      out.pdfPath = `${base}.pdf`
      if (pages > 0) out.pages = pages
    } catch {
      /* the Word file may still be written */
    }
  }
  try {
    writeFileSync(`${base}.docx`, cheatSheetDocx(sheet))
    out.docxPath = `${base}.docx`
  } catch {
    /* left out */
  }
  return out
}
