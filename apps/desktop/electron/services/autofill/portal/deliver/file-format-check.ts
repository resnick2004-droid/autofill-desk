import { readFileSync } from 'fs'
import { inflateRawSync } from 'zlib'
import type { DeliverableStudentStep, PortalDeliverableSummary } from '@copilot/shared'
import { listZipEntries, type ZipEntry } from '../documents/document-extractor'
import { isMonospaceFace, STANDARD_FACES } from './format-faces'
import {
  STANDARD_FONT,
  pageWindow,
  wordsPerPage,
  type NumberRange,
  type StatedFileType,
  type StatedFormat,
  type StatedFormatField
} from './stated-format'

/**
 * The built file itself against a stated format (plan B9): read the .docx / .pptx parts the app
 * wrote and check every typed field the file can show — line spacing, type size and face, margins,
 * a title page, the length (words counted from the file's text, pages estimated by the same
 * words-per-page formula the writer's target came from) and the slide count. A format requirement
 * whose fields all map here is decided by this check, never by a model reading the text. A stated
 * file type the app does not build becomes a student step (`convert-file`), never "covered".
 *
 * Deterministic and pure apart from reading the files. The markup rules keep their place: code
 * keeps its monospace face (`format/markup-office.ts`), so monospace runs are not judged for face
 * or size, and tables are not judged for spacing.
 */

// ── Reading the files ───────────────────────────────────────────────────────────────────────────

const MAX_ENTRY_BYTES = 32 * 1024 * 1024

function readEntry(buf: Buffer, e: ZipEntry): string | null {
  const at = e.localHeaderOffset
  if (at < 0 || at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) return null
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
  const end = start + e.compressedSize
  if (end > buf.length || end < start) return null
  const data = buf.subarray(start, end)
  try {
    if (e.compressionMethod === 0) return data.toString('utf8')
    if (e.compressionMethod === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }).toString('utf8')
  } catch {
    return null
  }
  return null
}

function entryText(buf: Buffer, name: string): string | null {
  let entries: ZipEntry[] = []
  try {
    entries = listZipEntries(buf)
  } catch {
    return null
  }
  const e = entries.find((x) => x.name.toLowerCase() === name.toLowerCase())
  return e ? readEntry(buf, e) : null
}

const attr = (xml: string, el: string, name: string): string | undefined => {
  const m = new RegExp(`<w:${el}\\b[^>]*?\\bw:${name}="([^"]*)"`).exec(xml)
  return m ? m[1] : undefined
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

interface StyleProps {
  line?: number
  font?: string
  sz?: number
}

function propsOf(pPr: string, rPr: string): StyleProps {
  const line = attr(pPr, 'spacing', 'line')
  const font = attr(rPr, 'rFonts', 'ascii')
  const sz = attr(rPr, 'sz', 'val')
  return {
    ...(line !== undefined ? { line: Number(line) } : {}),
    ...(font ? { font } : {}),
    ...(sz !== undefined ? { sz: Number(sz) } : {})
  }
}

/** Paragraph styles and document defaults of word/styles.xml. */
function readStyles(xml: string): { defaults: StyleProps; styles: Map<string, StyleProps & { basedOn?: string }> } {
  const dd = /<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/.exec(xml)?.[1] ?? ''
  const defaults = propsOf(/<w:pPrDefault>([\s\S]*?)<\/w:pPrDefault>/.exec(dd)?.[1] ?? '', /<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/.exec(dd)?.[1] ?? '')
  const styles = new Map<string, StyleProps & { basedOn?: string }>()
  for (const m of xml.matchAll(/<w:style\b[^>]*\bw:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const body = m[2]
    const pPr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(body)?.[1] ?? ''
    const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(body)?.[1] ?? ''
    const basedOn = attr(body, 'basedOn', 'val')
    styles.set(m[1], { ...propsOf(pPr, rPr), ...(basedOn ? { basedOn } : {}) })
  }
  return { defaults, styles }
}

export { isMonospaceFace, STANDARD_FACES }

export interface ObservedRun {
  font: string
  sizePt: number
}

export interface ObservedParagraph {
  style: string
  /** Multiple of single spacing. */
  spacing: number
  text: string
  runs: ObservedRun[]
  /** Holds a page break. */
  pageBreak: boolean
}

export interface ObservedDocx {
  paragraphs: ObservedParagraph[]
  /** Inches: top, right, bottom, left. */
  margins: [number, number, number, number] | null
  /** Words of the body: everything but the title block and the References list. */
  bodyWords: number
  /** A page break between the title block and the body. */
  titlePage: boolean
}

const wordsIn = (text: string): number => (text.match(/\S+/g) || []).length

/** The layout of a .docx as Word would lay it out (null when it is not a readable Word file). Pure. */
export function readDocxLayout(buf: Buffer): ObservedDocx | null {
  const doc = entryText(buf, 'word/document.xml')
  if (!doc) return null
  const { defaults, styles } = readStyles(entryText(buf, 'word/styles.xml') ?? '')
  const inherited = (styleId: string, key: keyof StyleProps): number | string | undefined => {
    let id: string | undefined = styleId
    for (let hops = 0; id && hops < 6; hops++) {
      const s = styles.get(id)
      if (!s) break
      if (s[key] !== undefined) return s[key]
      id = s.basedOn
    }
    return defaults[key]
  }
  // Paragraphs outside tables (a table's cells are not judged for spacing or length)
  const body = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '')
  const paragraphs: ObservedParagraph[] = []
  for (const m of body.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const inner = m[1] ?? ''
    const pPr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(inner)?.[1] ?? ''
    const style = attr(pPr, 'pStyle', 'val') ?? 'Normal'
    const lineRaw = attr(pPr, 'spacing', 'line')
    const line = lineRaw !== undefined ? Number(lineRaw) : Number(inherited(style, 'line') ?? 240)
    const runs: ObservedRun[] = []
    let text = ''
    for (const r of inner.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
      const rInner = r[1]
      const t = [...rInner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((x) => decodeXml(x[1])).join('')
      if (!t.trim()) continue
      text += t
      const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(rInner)?.[1] ?? ''
      const font = attr(rPr, 'rFonts', 'ascii') ?? String(inherited(style, 'font') ?? '')
      const sz = Number(attr(rPr, 'sz', 'val') ?? inherited(style, 'sz') ?? 20)
      runs.push({ font, sizePt: sz / 2 })
    }
    paragraphs.push({ style, spacing: line / 240, text, runs, pageBreak: /<w:br\b[^>]*w:type="page"/.test(inner) || /<w:pageBreakBefore\b/.test(pPr) })
  }
  const sect = /<w:sectPr\b[\s\S]*?<\/w:sectPr>/.exec(doc)?.[0] ?? ''
  const mar = ['top', 'right', 'bottom', 'left'].map((side) => attr(sect, 'pgMar', side))
  const margins = mar.every((v) => v !== undefined) ? (mar.map((v) => Number(v) / 1440) as [number, number, number, number]) : null

  const isTitleBlock = (p: ObservedParagraph): boolean => p.style === 'Title' || p.style === 'Subtitle'
  const firstRef = paragraphs.findIndex((p) => p.style === 'Reference')
  const refHeading = firstRef > 0 && /^Heading/.test(paragraphs[firstRef - 1].style) ? firstRef - 1 : firstRef
  const bodyWords = paragraphs
    .filter((p, i) => !isTitleBlock(p) && p.style !== 'Reference' && (refHeading < 0 || i < refHeading))
    .reduce((n, p) => n + wordsIn(p.text), 0)
  const lastTitle = paragraphs.reduce((at, p, i) => (isTitleBlock(p) ? i : at), -1)
  const firstBody = paragraphs.findIndex((p, i) => i > lastTitle && p.text.trim().length > 0)
  const titlePage = lastTitle >= 0 && paragraphs.slice(lastTitle, firstBody < 0 ? undefined : firstBody + 1).some((p) => p.pageBreak)
  return { paragraphs, margins, bodyWords, titlePage }
}

/** Slides in a .pptx (null when it is not a readable deck). Pure. */
export function readPptxSlideCount(buf: Buffer): number | null {
  let entries: ZipEntry[] = []
  try {
    entries = listZipEntries(buf)
  } catch {
    return null
  }
  if (!entries.some((e) => /^ppt\/presentation\.xml$/i.test(e.name))) return null
  return entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name)).length
}

// ── Checking ────────────────────────────────────────────────────────────────────────────────────

export interface FieldCheck {
  field: StatedFormatField
  /** File name it was read from. */
  file: string
  ok: boolean
  /** What the instructions ask, in plain words ("double spaced", "12 pt", "3–4 pages"). */
  expected: string
  /** What the file has ("line spacing 1.33", "about 6.1 pages (1,570 words)"). */
  observed: string
}

export interface FormatFileCheck {
  fields: FieldCheck[]
  /** Requirement id → coverage decided by the file, for requirements whose typed fields the file showed. */
  byRequirement: Record<string, { status: 'covered' | 'partial'; where: string }>
  /** Requirement ids that ask only for a file type the app does not build: a student step, not an item. */
  stepOnly: string[]
  studentSteps: DeliverableStudentStep[]
}

const r2 = (n: number): number => Math.round(n * 100) / 100
const within = (v: number, r: NumberRange, slack = 0.01): boolean => (r.min === undefined || v >= r.min - slack) && (r.max === undefined || v <= r.max + slack)

function rangeWords(r: NumberRange, unit: string): string {
  if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? `${r.min} ${unit}` : `${r.min}–${r.max} ${unit}`
  return r.min !== undefined ? `at least ${r.min} ${unit}` : `at most ${r.max} ${unit}`
}

const distinct = <T,>(xs: T[]): T[] => [...new Set(xs)]

function mostCommon<T>(xs: T[]): T | undefined {
  const counts = new Map<T, number>()
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
  let best: T | undefined
  let n = 0
  for (const [k, c] of counts) if (c > n) [best, n] = [k, c]
  return best
}

/** Every Word field the stated format names, checked on one observed .docx. */
export function checkDocxAgainstFormat(f: StatedFormat, doc: ObservedDocx, file: string): FieldCheck[] {
  const out: FieldCheck[] = []
  const texts = doc.paragraphs.filter((p) => p.text.trim())
  const runs = texts.flatMap((p) => p.runs).filter((r) => !isMonospaceFace(r.font))
  if (f.lineSpacing) {
    const seen = distinct(texts.map((p) => r2(p.spacing)))
    const ok = texts.length > 0 && texts.every((p) => within(p.spacing, f.lineSpacing as NumberRange))
    out.push({ field: 'line-spacing', file, ok, expected: `line spacing ${rangeWords(f.lineSpacing, '').trim()}`, observed: `line spacing ${seen.join(', ') || 'none'}` })
  }
  if (f.fontSizePt) {
    const seen = distinct(runs.map((r) => r.sizePt)).sort((a, b) => a - b)
    const ok = runs.length > 0 && runs.every((r) => within(r.sizePt, f.fontSizePt as NumberRange))
    out.push({ field: 'font-size', file, ok, expected: rangeWords(f.fontSizePt, 'pt'), observed: `${seen.join(', ') || 'no'} pt` })
  }
  if (f.fontFamily?.length) {
    const accepted = new Set(f.fontFamily.flatMap((x) => (x === STANDARD_FONT ? STANDARD_FACES : [x.toLowerCase()])))
    const seen = distinct(runs.map((r) => r.font))
    const ok = runs.length > 0 && runs.every((r) => accepted.has(r.font.toLowerCase()))
    out.push({ field: 'font-family', file, ok, expected: f.fontFamily.map((x) => (x === STANDARD_FONT ? 'a standard font' : x)).join(' or '), observed: seen.join(', ') || 'no text' })
  }
  if (f.marginsIn) {
    const ok = Boolean(doc.margins && doc.margins.every((m) => within(m, f.marginsIn as NumberRange)))
    out.push({ field: 'margins', file, ok, expected: `margins ${rangeWords(f.marginsIn, 'in')}`, observed: doc.margins ? `margins ${distinct(doc.margins.map(r2)).join(', ')} in` : 'no margins set' })
  }
  if (f.titlePage !== undefined) {
    out.push({ field: 'title-page', file, ok: doc.titlePage === f.titlePage, expected: f.titlePage ? 'a title page' : 'no title page', observed: doc.titlePage ? 'a title page' : 'no title page' })
  }
  if (f.words) {
    const exact = f.words.min !== undefined && f.words.min === f.words.max
    const lo = f.words.min !== undefined ? f.words.min * 0.9 : 0
    const hi = f.words.max !== undefined ? f.words.max * 1.1 : Number.POSITIVE_INFINITY
    out.push({ field: 'words', file, ok: doc.bodyWords >= lo && doc.bodyWords <= hi, expected: `${exact ? 'about ' : ''}${rangeWords(f.words, 'words')}`, observed: `${doc.bodyWords.toLocaleString('en-US')} words` })
  }
  if (f.pages) {
    // The same formula the writer's target came from, on the layout the file actually has
    const body = texts.filter((p) => p.style !== 'Title' && p.style !== 'Subtitle' && p.style !== 'Reference')
    const bodyRuns = body.flatMap((p) => p.runs).filter((r) => !isMonospaceFace(r.font))
    const layout = {
      font: mostCommon(bodyRuns.map((r) => r.font)) ?? 'Georgia',
      sizePt: mostCommon(bodyRuns.map((r) => r.sizePt)) ?? 11,
      spacing: mostCommon(body.map((p) => r2(p.spacing))) ?? 1,
      marginIn: doc.margins ? doc.margins[3] : 1
    }
    const wpp = wordsPerPage(layout)
    const pages = doc.bodyWords / wpp
    const w = pageWindow(f.pages)
    // A quarter page either way: the estimate is an estimate
    const ok = pages >= w.min - 0.25 && pages <= w.max + 0.25
    out.push({
      field: 'pages',
      file,
      ok,
      expected: rangeWords(f.pages, 'pages'),
      observed: `about ${r2(pages)} pages (${doc.bodyWords.toLocaleString('en-US')} words at about ${wpp} a page)`
    })
  }
  return out
}

/** The slide count the stated format names, checked on a deck's slide count (the cover slide may or may not count). */
export function checkSlidesAgainstFormat(f: StatedFormat, slideCount: number, file: string): FieldCheck[] {
  if (!f.slides) return []
  const exact = f.slides.min !== undefined && f.slides.min === f.slides.max
  // An exact "10 slides" allows one either way (cover, references), as the count check always has
  const window: NumberRange = exact ? { min: (f.slides.min as number) - 1, max: (f.slides.max as number) + 1 } : f.slides
  const ok = [slideCount, slideCount - 1].some((n) => n >= 1 && within(n, window, 0))
  return [{ field: 'slides', file, ok, expected: rangeWords(f.slides, 'slides'), observed: `${slideCount} slides` }]
}

/** Types the app builds, and the stated types a built file already is. */
const SAME_TYPE: Record<'docx' | 'pptx', StatedFileType[]> = { docx: ['docx', 'doc'], pptx: ['pptx', 'ppt'] }

const FILE_FIELDS: StatedFormatField[] = ['line-spacing', 'font-size', 'font-family', 'margins', 'title-page', 'words', 'pages', 'slides']

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p

/**
 * Checks the deliverable's own files against a stated format and decides the format requirements it
 * can (see the file's comment). The work the student hands in is the paper (.docx of a paper,
 * mixed or project) and the deck (.pptx); a recording's talking points and a study guide are not
 * judged. `requirementText` names the requirement lines (id → text) for the student steps.
 */
export function checkDeliverableFormat(
  f: StatedFormat,
  summary: Pick<PortalDeliverableSummary, 'kind' | 'files'>,
  requirementText: Record<string, string> = {},
  read: (path: string) => Buffer = (p) => readFileSync(p)
): FormatFileCheck {
  const fields: FieldCheck[] = []
  const handedIn = summary.files.filter(
    (x) =>
      (x.kind === 'docx' && (summary.kind === 'paper' || summary.kind === 'mixed' || summary.kind === 'project')) ||
      (x.kind === 'pptx' && (summary.kind === 'presentation' || summary.kind === 'mixed' || summary.kind === 'project'))
  )
  for (const file of handedIn) {
    let buf: Buffer
    try {
      buf = read(file.path)
    } catch {
      continue
    }
    if (file.kind === 'docx') {
      const doc = readDocxLayout(buf)
      if (doc) fields.push(...checkDocxAgainstFormat(f, doc, baseName(file.path)))
    } else {
      const n = readPptxSlideCount(buf)
      if (n !== null) fields.push(...checkSlidesAgainstFormat(f, n, baseName(file.path)))
    }
  }

  // A file type the built files are not: a step for the student, per file.
  // When statedFormat asks for a PDF and a verified PDF file (%PDF-) was built directly, the paper
  // satisfies the PDF requirement with zero manual conversion step.
  const hasBuiltPdf =
    f.fileType === 'pdf' &&
    summary.files.some((x) => {
      if (x.kind !== 'pdf') return false
      try {
        const b = read(x.path)
        return b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-'
      } catch {
        return false
      }
    })
  const studentSteps: DeliverableStudentStep[] = []
  let typeMet = hasBuiltPdf
  if (f.fileType) {
    const requirement = (f.from?.['file-type'] ?? []).map((id) => requirementText[id]).find(Boolean)
    for (const file of handedIn) {
      const from = file.kind as 'docx' | 'pptx'
      if (SAME_TYPE[from].includes(f.fileType)) {
        typeMet = true
        continue
      }
      if (from === 'docx' && f.fileType === 'pdf' && hasBuiltPdf) {
        typeMet = true
        continue
      }
      studentSteps.push({ kind: 'convert-file', fileLabel: file.label, filePath: file.path, from, to: f.fileType, ...(requirement ? { requirement } : {}) })
    }
  }

  // Coverage per requirement: every typed field it names that a file showed must hold
  const byRequirement: FormatFileCheck['byRequirement'] = {}
  const stepOnly: string[] = []
  const ids = new Set(Object.values(f.from ?? {}).flat())
  for (const id of ids) {
    const named = (Object.entries(f.from ?? {}) as Array<[StatedFormatField, string[]]>).filter(([, list]) => list.includes(id)).map(([field]) => field)
    const checks = fields.filter((c) => named.includes(c.field) && FILE_FIELDS.includes(c.field))
    const typeNamed = named.includes('file-type') && Boolean(f.fileType)
    if (checks.length > 0) {
      const failed = checks.filter((c) => !c.ok)
      const shown = failed.length > 0 ? failed : checks
      // The file is named only when there are two (a paper and a deck)
      const oneFile = new Set(fields.map((c) => c.file)).size <= 1
      byRequirement[id] = {
        status: failed.length === 0 ? 'covered' : 'partial',
        where: shown.map((c) => `${oneFile ? '' : `${c.file}: `}${c.observed}${c.ok ? '' : ` — asked ${c.expected}`}`).join('; ').slice(0, 240)
      }
    } else if (typeNamed && named.every((x) => x === 'file-type' || !FILE_FIELDS.includes(x))) {
      // Only a file type (and fields no file can show): met by the built file, or left to the student
      if (typeMet && studentSteps.length === 0) byRequirement[id] = { status: 'covered', where: `built as ${f.fileType}` }
      else if (studentSteps.length > 0 && named.every((x) => x === 'file-type')) stepOnly.push(id)
    }
  }
  return { fields, byRequirement, stepOnly, studentSteps }
}
