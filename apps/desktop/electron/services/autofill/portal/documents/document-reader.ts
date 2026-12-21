/**
 * Reads a document's bytes into its WHOLE text (the `DocumentReader` of portal/course/course-source.ts).
 *
 * - PDF: Mozilla pdf.js (`pdfjs-dist`, legacy build, run in-process with its "fake worker"). Every
 *   page, in content order, a `[[page n]]` line before each page's text. Lines are rebuilt from the
 *   text items' positions. Pages with (almost) no text items are counted as image pages; a document
 *   whose pages are mostly image pages is `scanned`. A scan's image pages then go through local
 *   text recognition (text-recognition.ts; `opts.recognizeText === false` skips it): readable
 *   recognised text makes it `text` (with `recognizedPages`), anything else leaves it `scanned`.
 * - DOCX / PPTX / HTML / plain text: the hand-written extractors of document-extractor.ts, without
 *   their 35,000-character cap. PPTX slides carry page marks; HTML also returns its links.
 * - Audio, video and images: `media`, no text.
 *
 * Never throws, never logs document text. Work has a ceiling (see PDF_LIMITS) far above a 600-page
 * book; `opts.signal` stops it between pages.
 */
import { pageMark, type CourseLink, type DocumentReader, type DocumentText } from '../course/course-source'
import {
  cleanExtractedText,
  detectKind,
  extractDocxFromEntries,
  extractPptxFromEntries,
  extractTextFromHtml,
  isMostlyUtf8Text,
  listZipEntries
} from './document-extractor'
import { looksLikeGarbledText } from '../course-model/source-store'
import { findCMapDir, loadPdfJs, LocalBinaryData, type PdfJsModule } from './pdfjs-node'
import { recognizePdfPages } from './text-recognition'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Ceilings and thresholds
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const PDF_LIMITS = {
  /**
   * Wall-clock budget for one PDF. Measured: a synthetic 600-page text PDF (~1.9 M characters) reads
   * in a few seconds, so this is far above any course reading; it exists so that a hostile or broken
   * file cannot hold the app. Pages not reached are not in `text` (the last page mark < `pages`).
   */
  totalMs: 180_000,
  /** One page's text may take this long (a page with tens of thousands of items still takes < 1 s). */
  pageMs: 30_000,
  /** Opening the document (xref parse or rebuild of a damaged file). */
  openMs: 60_000,
  /** Pages read at most. A 600-page textbook reads whole. */
  maxPages: 5_000
}

/**
 * A page counts as an image page (no text layer, a candidate for text recognition) when it carries
 * fewer than this many non-space characters. 40 is about one short line: it absorbs a page number,
 * a figure caption or a scanning app's stamp ("Scanned with CamScanner" is 20), while a page of
 * running text carries well over a thousand and a sparse slide title page still a few dozen.
 */
export const IMAGE_PAGE_MAX_CHARS = 40

/**
 * A PDF is `scanned` when at least half its pages are image pages. A text reading with a few
 * figure-only pages stays far below half; a library scan with a printed cover/copyright page is
 * nearly all image pages. At exactly half the doubt is resolved toward `scanned`: wrongly calling a
 * half-scanned file `text` would hide its missing half, while wrongly calling it `scanned` only
 * costs a text-recognition pass (and `text` still carries the text layer it has).
 */
export const SCANNED_MIN_IMAGE_PAGE_SHARE = 0.5

/**
 * Page furniture: lines that repeat on at least half the pages that have any text, in a document
 * of three or more such pages (digits folded, so "Page 3 of 17" and a dated stamp still repeat).
 * Running heads, footers and the stamp a library or archive prints on every page of a scan
 * ("Downloaded from … All use subject to …") are text, but they are not what the page says: a
 * scan that carries only such a stamp has a text layer on every page and no content in it.
 */
export function pageFurnitureLines(pageTexts: string[]): Set<string> {
  const withText = pageTexts.filter((t) => t.trim().length > 0)
  const out = new Set<string>()
  if (withText.length < 3) return out
  const seen = new Map<string, number>()
  for (const t of withText) {
    for (const key of new Set(t.split('\n').map(furnitureKey).filter(Boolean))) seen.set(key, (seen.get(key) || 0) + 1)
  }
  for (const [key, n] of seen) if (n * 2 >= withText.length) out.add(key)
  return out
}

function furnitureKey(line: string): string {
  return line.trim().replace(/\s+/g, ' ').replace(/\d+/g, '#')
}

/**
 * Furniture on one page is a few lines. When more of a page than this repeats across the document
 * the pages are copies of each other (a worksheet printed three times), and that is content.
 */
export const PAGE_FURNITURE_MAX_CHARS = 600

/** A page's text without the document's furniture lines. */
export function pageOwnText(pageText: string, furniture: Set<string>): string {
  if (furniture.size === 0) return pageText
  const lines = pageText.split('\n')
  const kept = lines.filter((l) => !furniture.has(furnitureKey(l)))
  const removed = lines.filter((l) => furniture.has(furnitureKey(l))).join('').replace(/\s+/g, '').length
  if (removed > PAGE_FURNITURE_MAX_CHARS) return pageText
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Pages (1-based) that are pictures: less own text than `IMAGE_PAGE_MAX_CHARS`, furniture aside. */
export function imagePageNumbers(pageTexts: string[], furniture = pageFurnitureLines(pageTexts)): number[] {
  const out: number[] = []
  pageTexts.forEach((t, i) => {
    if (pageOwnText(t, furniture).replace(/\s+/g, '').length < IMAGE_PAGE_MAX_CHARS) out.push(i + 1)
  })
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Media
// ─────────────────────────────────────────────────────────────────────────────────────────────

const MEDIA_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif|svg|ico|mp3|m4a|aac|wav|flac|ogg|oga|opus|wma|mp4|m4v|mov|avi|mkv|webm|wmv|flv|mpe?g|3gp)$/i
const MEDIA_MIME_RE = /^(?:audio|video|image)\//i

function hasMediaMagic(b: Buffer): boolean {
  if (b.length < 4) return false
  const ascii = (start: number, end: number): string => b.subarray(start, Math.min(end, b.length)).toString('latin1')
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return true // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true // JPEG
  if (ascii(0, 4) === 'GIF8') return true
  if (ascii(0, 2) === 'BM' && b.length > 14 && b.readUInt32LE(2) === b.length) return true // BMP (size field matches)
  if (ascii(0, 4) === 'II*\u0000' || ascii(0, 4) === 'MM\u0000*') return true // TIFF
  if (ascii(0, 4) === 'RIFF' && /^(?:WEBP|WAVE|AVI )$/.test(ascii(8, 12))) return true
  if (ascii(4, 8) === 'ftyp') return true // MP4 / M4A / MOV / HEIC / AVIF / 3GP
  if (ascii(0, 3) === 'ID3') return true // MP3 with tags
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return true // MPEG audio frame
  if (ascii(0, 4) === 'fLaC' || ascii(0, 4) === 'OggS') return true
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true // Matroska / WebM
  if (ascii(0, 3) === 'FLV') return true
  if (b.length >= 16 && b.subarray(0, 16).equals(Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'))) return true // ASF (WMA/WMV)
  return false
}

function isMediaHint(nameOrMime: string): boolean {
  const hint = (nameOrMime || '').trim().toLowerCase()
  const path = hint.split(/[?#]/)[0]
  return MEDIA_MIME_RE.test(hint) || MEDIA_EXT_RE.test(path)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Text quality
// ─────────────────────────────────────────────────────────────────────────────────────────────

const PAGE_MARK_LINE_RE = /^\[\[page \d+\]\]$/gm

function stripPageMarks(text: string): string {
  return text.replace(PAGE_MARK_LINE_RE, '').trim()
}

/**
 * Glyph noise: undecodable fonts give either Latin-looking nonsense (looksLikeGarbledText, checked
 * on windows spread over the whole text so that one odd cover page does not condemn a book) or
 * private-use / control / replacement characters.
 */
export function isGlyphNoise(text: string): boolean {
  const body = text.replace(/\s+/g, '')
  if (!body) return false
  let bad = 0
  for (const ch of body) {
    const c = ch.codePointAt(0) || 0
    if ((c >= 0xe000 && c <= 0xf8ff) || c >= 0xf0000 || c === 0xfffd || c < 0x20 || (c >= 0x7f && c < 0xa0)) bad++
  }
  if (body.length >= 20 && bad / body.length > 0.3) return true

  const W = 20_000
  const windows = Math.min(5, Math.max(1, Math.ceil(text.length / W)))
  let judged = 0
  let garbled = 0
  for (let i = 0; i < windows; i++) {
    const start = windows === 1 ? 0 : Math.floor(((text.length - W) * i) / (windows - 1))
    const sample = text.slice(Math.max(0, start), Math.max(0, start) + W)
    const tokens = (sample.toLowerCase().match(/[a-z\u00e0-\u00ff]+/g) || []).filter((t) => t.length >= 2)
    if (tokens.length < 150) continue // too little Latin text to judge (looksLikeGarbledText's own floor)
    judged++
    if (looksLikeGarbledText(sample)) garbled++
  }
  return judged > 0 && garbled * 2 > judged
}

function qualityOfText(text: string): 'text' | 'unreadable' | 'empty' {
  const body = stripPageMarks(text)
  if (!body) return 'empty'
  return isGlyphNoise(body) ? 'unreadable' : 'text'
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// HTML links
// ─────────────────────────────────────────────────────────────────────────────────────────────

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

/** Every `<a href>` with its text; absolute against `baseUrl` (or a `<base href>`) when given. */
export function extractHtmlLinks(html: string, baseUrl?: string): CourseLink[] {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  let base = baseUrl
  const baseTag = cleaned.match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
  if (baseTag) {
    const raw = decodeBasicEntities((baseTag[1] ?? baseTag[2] ?? baseTag[3] ?? '').trim())
    try {
      base = new URL(raw, baseUrl).href
    } catch {
      /* keep baseUrl */
    }
  }
  const links: CourseLink[] = []
  const seen = new Set<string>()
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cleaned)) !== null) {
    const attrs = m[1]
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (!hrefMatch) continue
    const rawHref = decodeBasicEntities((hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim())
    if (!rawHref || rawHref === '#' || /^(?:javascript|mailto|tel|data|blob):/i.test(rawHref)) continue
    let href: string
    try {
      href = base ? new URL(rawHref, base).href : new URL(rawHref).href
    } catch {
      if (base) continue
      href = rawHref // no base given: a relative address stays as written
    }
    if (!/^(?:https?|ftp):/i.test(href) && /^[a-z][a-z0-9+.-]*:/i.test(href)) continue
    let text = decodeBasicEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    if (!text) {
      const label = attrs.match(/\b(?:aria-label|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
      text = label ? decodeBasicEntities(label[1] ?? label[2] ?? '').replace(/\s+/g, ' ').trim() : ''
    }
    if (!text) {
      const alt = m[2].match(/<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
      text = alt ? decodeBasicEntities(alt[1] ?? alt[2] ?? '').replace(/\s+/g, ' ').trim() : ''
    }
    const key = `${href}\u0000${text}`
    if (seen.has(key)) continue
    seen.add(key)
    links.push({ text, href })
  }
  // An embedded frame is a link to what it shows (a post board or a document set into the page):
  // instructions that only embed their board have no anchor at all.
  const frameRe = /<(?:iframe|frame|embed)\b([^>]*)>/gi
  while ((m = frameRe.exec(cleaned)) !== null) {
    const attrs = m[1]
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (!srcMatch) continue
    const rawSrc = decodeBasicEntities((srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim())
    if (!rawSrc || /^(?:javascript|about|data|blob):/i.test(rawSrc)) continue
    let href: string
    try {
      href = base ? new URL(rawSrc, base).href : new URL(rawSrc).href
    } catch {
      continue
    }
    if (!/^https?:/i.test(href)) continue
    const label = attrs.match(/\b(?:title|aria-label|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    const text = label ? decodeBasicEntities(label[1] ?? label[2] ?? '').replace(/\s+/g, ' ').trim() : ''
    if (links.some((l) => l.href === href)) continue
    links.push({ text, href })
  }
  return links
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// PDF
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The subset of pdf.js's text item that line rebuilding uses. */
export interface PdfTextItem {
  str: string
  /** [a, b, c, d, e, f]: e/f the origin, |(c, d)| the font size for horizontal text. */
  transform: number[]
  width: number
  height: number
  dir?: string
  hasEOL?: boolean
}

interface PlacedItem {
  str: string
  x: number
  y: number
  end: number
  size: number
  rotated: boolean
}

/** The value a quarter of the way up (the lower quartile); 0 for no values. */
function lowerQuartile(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor((s.length - 1) / 4)]
}

/**
 * Rebuilds one page's lines from its text items, in content order (the order a PDF's producer
 * wrote, which is reading order for single- and multi-column text alike; sorting by position
 * would interleave columns). Same baseline → one line; a horizontal gap → a space; a vertical
 * jump larger than the page's usual line step (or a jump back up, e.g. a new column) → a blank
 * line between paragraphs.
 */
export function rebuildPageText(items: PdfTextItem[]): string {
  const placed: PlacedItem[] = []
  for (const it of items) {
    if (typeof it.str !== 'string' || !Array.isArray(it.transform) || it.transform.length < 6) continue
    if (it.str === '') continue
    const [a, b, c, d, e, f] = it.transform
    const size = Math.max(1, Math.hypot(c, d) || Math.hypot(a, b) || it.height || 1)
    // Rotated text (a vertical axis label, a margin stamp) is kept as its own line.
    const rotated = Math.abs(b) > 0.01 && Math.abs(b) > Math.abs(a) * 0.1
    placed.push({ str: it.str, x: e, y: f, end: e + (rotated ? 0 : it.width || 0), size, rotated })
  }
  if (placed.length === 0) return ''

  // Group into lines.
  const lines: Array<{ y: number; size: number; parts: PlacedItem[] }> = []
  let cur: { y: number; size: number; parts: PlacedItem[] } | null = null
  for (const p of placed) {
    if (cur && !p.rotated && !cur.parts[0].rotated) {
      const last = cur.parts[cur.parts.length - 1]
      const sameBaseline = Math.abs(p.y - cur.y) <= 0.5 * Math.max(cur.size, p.size)
      // A jump far back to the left on the same baseline is a new line (a table row's new cell
      // block or a second column written at the same height).
      const backwards = p.x < last.end - Math.max(cur.size, p.size) * 2 && p.x < cur.parts[0].x + 1
      if (sameBaseline && !backwards) {
        cur.parts.push(p)
        cur.size = Math.max(cur.size, p.size)
        continue
      }
    }
    cur = { y: p.y, size: p.size, parts: [p] }
    lines.push(cur)
  }

  const lineTexts = lines.map((line) => {
    let out = ''
    let prev: PlacedItem | null = null
    for (const p of line.parts) {
      if (prev) {
        const gap = p.x - prev.end
        const needsSpace = gap > Math.min(prev.size, p.size) * 0.15 && !/\s$/.test(out) && !/^\s/.test(p.str)
        if (needsSpace) out += ' '
      }
      out += p.str
      prev = p
    }
    return out.replace(/[ \t\u00a0]+/g, ' ').trim()
  })

  // Usual line step on this page: the lower quartile of downward baseline steps between consecutive
  // lines (paragraph gaps are the larger steps, so they do not pull it up even on a short page).
  const steps: number[] = []
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i - 1].y - lines[i].y
    if (dy > 0 && dy < lines[i].size * 4) steps.push(dy)
  }
  const step = lowerQuartile(steps)

  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const t = lineTexts[i]
    if (!t) continue
    if (i > 0 && out.length > 0) {
      const dy = lines[i - 1].y - lines[i].y
      const size = Math.max(lines[i].size, lines[i - 1].size)
      const paragraph = dy < -size * 0.5 || (step > 0 ? dy > step * 1.4 && dy > size * 1.45 : dy > size * 1.8)
      if (paragraph && out[out.length - 1] !== '') out.push('')
    }
    out.push(t)
  }
  return out.join('\n').trim()
}

/**
 * Joins words hyphenated across a line end only when that is clearly right: a soft hyphen (U+00AD)
 * always; a hyphen-minus only when the joined word occurs elsewhere in the document unbroken
 * ("infor-\nmation" → "information"), or the hyphenated compound occurs elsewhere on one line
 * ("well-\nknown" → "well-known"). Otherwise the text is left as it is.
 */
export function joinHyphenatedLineEnds(text: string): string {
  const words = new Set((text.toLowerCase().match(/[\p{L}][\p{L}'-]*[\p{L}]/gu) || []))
  return text.replace(/([\p{L}]+)([-\u00ad])\n(\p{Ll}[\p{L}]*)/gu, (whole, left: string, hy: string, right: string) => {
    if (hy === '\u00ad') return left + right
    if (left.length < 2) return whole
    const joined = (left + right).toLowerCase()
    const compound = `${left}-${right}`.toLowerCase()
    if (words.has(compound)) return `${left}-${right}`
    if (words.has(joined)) return left + right
    return whole
  })
}

class ReadStopped extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal | undefined, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const finish = (fn: () => void): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => finish(() => reject(new ReadStopped('aborted')))
    const timer = setTimeout(() => finish(() => reject(new ReadStopped(`${what} took longer than ${ms} ms`))), Math.max(1, ms))
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e))
    )
  })
}

interface PdfReadResult {
  text: string
  quality: DocumentText['quality']
  pages?: number
  imagePages?: number
  recognizedPages?: number
  recognitionStopped?: DocumentText['recognitionStopped']
  recognizedEarlier?: boolean
}

/**
 * Recognised text needs at least this many letters and digits, over all recognised pages, before a
 * scan counts as read: a page number, a stamp or a few fragments of a photo are not a reading.
 */
export const RECOGNIZED_MIN_CHARS = 200

/**
 * Text recognition of a scan's image pages (text-recognition.ts), merged page by page with the
 * text layer it has (a cover page, a scanner's stamp): each page keeps its `pageMark(n)` line, the
 * text layer first, then the recognised text. `drawText` (a file whose text layer no font could
 * decode) has each page's text drawn into its picture, so the page is read as it looks. The
 * OUTCOME is judged with the same checks as any text: readable text → `quality: 'text'` (also
 * when the page/time limit stopped recognition early; `recognizedPages` < `imagePages` then says
 * so); glyph noise, too little or nothing → null (the caller keeps the scan as `scanned`, as
 * before recognition existed).
 */
async function recognizeImagePages(
  bytes: Buffer,
  layerTexts: string[],
  signal: AbortSignal | undefined,
  onPages: ((done: number, of: number) => void) | undefined,
  drawText: boolean
): Promise<PdfReadResult | null> {
  const furniture = pageFurnitureLines(layerTexts)
  const imagePages = imagePageNumbers(layerTexts, furniture)
  if (imagePages.length === 0) return null
  const rec = await recognizePdfPages(bytes, imagePages, {
    signal,
    drawText,
    ...(onPages ? { onStart: (of: number) => onPages(0, of), onPage: onPages } : {})
  })
  if (!rec || rec.pagesRecognized === 0 || signal?.aborted) return null
  const recognizedOnly = imagePages.map((n) => rec.pageTexts[n - 1] || '').join('\n\n')
  const recognizedChars = (recognizedOnly.match(/[\p{L}\p{N}]/gu) || []).length
  if (recognizedChars < RECOGNIZED_MIN_CHARS || isGlyphNoise(recognizedOnly)) return null
  // The furniture of a scan's text layer (an archive's stamp, which can name the source) is kept
  // on the first page that has it and not repeated on every recognised page after that.
  let furnitureKept = false
  const merged = layerTexts.map((layer, i) => {
    const ocr = (rec.pageTexts[i] || '').trim()
    let own = layer.trim()
    if (ocr && own && furniture.size > 0) {
      if (furnitureKept) own = pageOwnText(layer, furniture)
      else furnitureKept = pageOwnText(layer, furniture).length < own.length
    }
    const body = own && ocr ? `${own}\n\n${ocr}` : own || ocr
    return body ? `${pageMark(i + 1)}\n${body}` : pageMark(i + 1)
  })
  const text = joinHyphenatedLineEnds(merged.join('\n\n'))
  if (qualityOfText(text) !== 'text') return null
  const stopped = rec.stoppedBy === 'pages' || rec.stoppedBy === 'time' || rec.stoppedBy === 'engine' ? rec.stoppedBy : undefined
  return {
    text,
    quality: 'text',
    recognizedPages: rec.pagesRecognized,
    ...(stopped ? { recognitionStopped: stopped } : {}),
    ...(rec.fromSaved ? { recognizedEarlier: true } : {})
  }
}

/** The text layer, then (for a scan, unless turned off) text recognition with the text layer closed. */
async function readPdf(
  bytes: Buffer,
  signal: AbortSignal | undefined,
  recognize: boolean,
  onPages?: (done: number, of: number) => void
): Promise<PdfReadResult> {
  const { layerTexts, asPlainText, ...layer } = await readPdfTextLayer(bytes, signal)
  // A file that is a scan only because its text is page furniture: when recognition is off or
  // reads nothing, it stays what its text layer alone says it is.
  const unread = asPlainText ?? layer
  // A text layer no font could decode (glyph noise) is as good as none: the pages are read as
  // pictures, with their text drawn in them (bitmap fonts, fonts with no Unicode map)
  const undecodable = layer.quality === 'unreadable' && Boolean(layerTexts)
  if ((layer.quality !== 'scanned' && !undecodable) || !layerTexts || !recognize || signal?.aborted) return layer.quality === 'scanned' ? unread : layer
  try {
    const recognized = await recognizeImagePages(bytes, layerTexts, signal, onPages, undecodable)
    return recognized ? { ...recognized, pages: layer.pages, imagePages: layer.imagePages } : unread
  } catch {
    return unread
  }
}

async function readPdfTextLayer(
  bytes: Buffer,
  signal: AbortSignal | undefined
): Promise<PdfReadResult & { layerTexts?: string[]; asPlainText?: PdfReadResult }> {
  const started = Date.now()
  let pdfjs: PdfJsModule
  try {
    pdfjs = await loadPdfJs()
  } catch {
    return { text: '', quality: 'unreadable' }
  }
  if (signal?.aborted) return { text: '', quality: 'unreadable' }

  // pdf.js takes ownership of (and detaches) the array it is given: always a private copy.
  const data = new Uint8Array(bytes.length)
  data.set(bytes)
  const cMapDir = findCMapDir()
  const task = pdfjs.getDocument({
    data,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    stopAtErrors: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    useWorkerFetch: false,
    cMapPacked: true,
    // A non-empty value turns the CMap request on; LocalBinaryData reads the file itself.
    cMapUrl: cMapDir ? 'local-cmaps/' : undefined,
    BinaryDataFactory: LocalBinaryData as never
  } as Parameters<PdfJsModule['getDocument']>[0])
  // A password-protected file: with no `onPassword` handler pdf.js rejects at once (never prompts).
  // A file encrypted with an empty user password (copy/print restrictions only) opens normally.

  let doc: Awaited<typeof task.promise> | null = null
  try {
    doc = await withTimeout(task.promise, PDF_LIMITS.openMs, signal, 'opening the PDF')
    const total = doc.numPages
    if (!total) return { text: '', quality: 'empty', pages: 0, imagePages: 0 }
    const toRead = Math.min(total, PDF_LIMITS.maxPages)
    const pageTexts: string[] = []
    for (let n = 1; n <= toRead; n++) {
      // pdf.js runs in this thread and hands work back through promises only: let timers, the
      // abort signal and the app's own events run between pages.
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (signal?.aborted) throw new ReadStopped('aborted')
      const left = PDF_LIMITS.totalMs - (Date.now() - started)
      if (left <= 0) break // ceiling reached: pages after this one are not in the text
      let pageText = ''
      try {
        const page = await withTimeout(doc.getPage(n), Math.min(PDF_LIMITS.pageMs, left), signal, `page ${n}`)
        const content = await withTimeout(page.getTextContent(), Math.min(PDF_LIMITS.pageMs, left), signal, `page ${n} text`)
        pageText = rebuildPageText(content.items as PdfTextItem[])
        page.cleanup()
      } catch {
        if (signal?.aborted) throw new ReadStopped('aborted')
        pageText = '' // one damaged or stuck page does not lose the rest
      }
      pageTexts.push(pageText)
    }
    // Judged once every page is read: what repeats on most pages is furniture, not the page's text
    const imagePages = imagePageNumbers(pageTexts).length
    // Pages never reached (ceiling) are not counted as image pages; `pages` stays the true total.
    const read = pageTexts.length
    const anyText = pageTexts.some((t) => t.trim().length > 0)
    let text = anyText ? pageTexts.map((t, i) => (t ? `${pageMark(i + 1)}\n${t}` : pageMark(i + 1))).join('\n\n') : ''
    text = joinHyphenatedLineEnds(text)
    const scanned = read > 0 && imagePages / read >= SCANNED_MIN_IMAGE_PAGE_SHARE
    const quality = qualityOfText(text)
    const plain: PdfReadResult = { text: quality === 'text' ? text : '', quality: quality === 'empty' ? 'unreadable' : quality, pages: total, imagePages }
    // Handed on blank so that recognition reads every page, not only the ones with no text
    if (quality === 'unreadable' && !scanned) return { ...plain, layerTexts: pageTexts.map(() => '') }
    if (scanned) {
      // `text` keeps whatever text layer exists; readPdf then runs text recognition on the image pages.
      // Pages with no text at all, counted without the furniture rule, say whether it was a scan anyway.
      const bare = pageTexts.filter((t) => t.replace(/\s+/g, '').length < IMAGE_PAGE_MAX_CHARS).length
      const byFurnitureOnly = bare / read < SCANNED_MIN_IMAGE_PAGE_SHARE
      return {
        text: isGlyphNoise(stripPageMarks(text)) ? '' : text,
        quality: 'scanned',
        pages: total,
        imagePages,
        layerTexts: pageTexts,
        asPlainText: byFurnitureOnly ? plain : undefined
      }
    }
    return plain
  } catch {
    return { text: '', quality: 'unreadable', pages: doc?.numPages }
  } finally {
    try {
      await withTimeout(task.destroy(), 5_000, undefined, 'closing the PDF')
    } catch {
      /* already gone */
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The reader
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** `[Slide N]` section heads of the PPTX extractor become page marks (`[[page N]]`). */
const SLIDE_HEAD_RE = /^\[Slide (\d+)\]$/gm

export const readDocument: DocumentReader = async (bytes, nameOrMime, opts) => {
  const byteLength = bytes && typeof bytes.length === 'number' ? bytes.length : 0
  const hint = nameOrMime || ''
  try {
    if (!bytes || byteLength === 0) {
      const kind = detectKind(Buffer.alloc(0), hint)
      return { text: '', quality: 'empty', kind, byteLength: 0 }
    }
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    const kind = detectKind(buf, hint)

    const isDocumentMagic =
      buf.subarray(0, 5).toString('latin1') === '%PDF-' || (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05))
    if (!isDocumentMagic && (hasMediaMagic(buf) || (isMediaHint(hint) && kind !== 'html'))) {
      return { text: '', quality: 'media', kind: 'unknown', byteLength }
    }

    switch (kind) {
      case 'pdf': {
        // A file named .pdf that is not one (an HTML error page): read as what it really is.
        if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) break
        const r = await readPdf(buf, opts?.signal, opts?.recognizeText !== false, opts?.onPages)
        return { kind, byteLength, ...r }
      }
      case 'docx': {
        const entries = listZipEntries(buf)
        const text = extractDocxFromEntries(buf, entries, Infinity)
        if (!text) {
          const hasBody = entries.some((e) => e.name.toLowerCase() === 'word/document.xml')
          return { text: '', quality: hasBody ? 'empty' : 'unreadable', kind, byteLength }
        }
        const quality = qualityOfText(text)
        return { text: quality === 'text' ? text : '', quality, kind, byteLength }
      }
      case 'pptx': {
        const entries = listZipEntries(buf)
        const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name)).length
        let marked = 0
        const text = extractPptxFromEntries(buf, entries, Infinity).replace(SLIDE_HEAD_RE, (_, n: string) => {
          marked++
          return pageMark(Number(n))
        })
        const imagePages = Math.max(0, slides - marked)
        // Slides that are only pictures are not run through text recognition (out of scope: PDF
        // scans only); a deck with no text at all stays `scanned`.
        if (!text) {
          return { text: '', quality: slides > 0 ? 'scanned' : 'unreadable', kind, byteLength, pages: slides, imagePages }
        }
        const quality = qualityOfText(text)
        return { text: quality === 'text' ? text : '', quality, kind, byteLength, pages: slides, imagePages }
      }
      case 'html': {
        const html = buf.toString('utf8')
        const text = extractTextFromHtml(html, Infinity)
        const links = extractHtmlLinks(html, opts?.baseUrl)
        const quality = qualityOfText(text)
        return { text: quality === 'text' ? text : '', quality, kind, byteLength, links }
      }
      case 'text':
        break
      default:
        if (!isMostlyUtf8Text(buf.subarray(0, Math.min(buf.length, 4096)))) {
          return { text: '', quality: 'unreadable', kind, byteLength }
        }
    }

    // Plain text (or a mislabelled text file).
    const plainKind = kind === 'pdf' ? detectKind(buf, '') : kind
    if (plainKind === 'html') return readDocument(buf, 'text/html', opts)
    if (!isMostlyUtf8Text(buf.subarray(0, Math.min(buf.length, 4096)))) {
      return { text: '', quality: 'unreadable', kind: plainKind, byteLength }
    }
    const text = cleanExtractedText(buf.toString('utf8').replace(/^\ufeff/, ''), Infinity)
    const quality = qualityOfText(text)
    return { text: quality === 'text' ? text : '', quality, kind: plainKind === 'unknown' ? 'text' : plainKind, byteLength }
  } catch {
    return { text: '', quality: 'unreadable', kind: 'unknown', byteLength }
  }
}
