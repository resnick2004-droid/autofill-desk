/**
 * Speaker notes as paragraphs in a deck PptxGenJS wrote.
 *
 * PptxGenJS writes a slide's notes as one paragraph: the text's line breaks stay inside a single
 * text run. OOXML breaks lines only with elements, so PowerPoint shows the notes as one block and
 * a heading, a list or the next paragraph runs into the text before it. The notes text is already
 * plain (`notesPlainText`: one block per line, no markup marks); here each of its lines becomes a
 * paragraph of its own, a blank line an empty paragraph. Every other part of the file is kept as
 * it was written. A deck that cannot be read back is returned unchanged.
 */
import { inflateRawSync } from 'zlib'
import { listZipEntries, type ZipEntry } from '../documents/document-extractor'
import { createZipBuffer } from '../../format/zip-write'

const NOTES_PART_RE = /^ppt\/notesSlides\/notesSlide\d+\.xml$/i
/** The notes placeholder's one paragraph: its head, run properties, escaped text, end properties. */
const ONE_PARAGRAPH_RE =
  /(<p:ph type="body"[\s\S]*?<p:txBody><a:bodyPr\/><a:lstStyle\/>)<a:p><a:r>(<a:rPr[^>]*\/>)<a:t>([^<]*)<\/a:t><\/a:r>(<a:endParaRPr[^>]*\/>)?<\/a:p>/

/** One notes page: its notes paragraph split at the text's line breaks. */
export function notesParagraphsXml(xml: string): string {
  return xml.replace(ONE_PARAGRAPH_RE, (whole: string, head: string, rPr: string, text: string, end?: string) => {
    const lines = text.split(/\r?\n/)
    if (lines.length < 2) return whole
    const empty = end || '<a:endParaRPr lang="en-US"/>'
    return head + lines.map((l) => (l.trim() ? `<a:p><a:r>${rPr}<a:t>${l.trimEnd()}</a:t></a:r></a:p>` : `<a:p>${empty}</a:p>`)).join('')
  })
}

function entryData(buf: Buffer, e: ZipEntry): Buffer | null {
  const at = e.localHeaderOffset
  if (at < 0 || at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) return null
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
  const end = start + e.compressedSize
  if (end > buf.length) return null
  const raw = buf.subarray(start, end)
  try {
    if (e.compressionMethod === 0) return Buffer.from(raw)
    if (e.compressionMethod === 8) {
      const data = inflateRawSync(raw, { maxOutputLength: Math.max(1, e.uncompressedSize) })
      return data.length === e.uncompressedSize ? data : null
    }
  } catch {
    return null
  }
  return null
}

/** The deck with every notes page's lines as paragraphs (unchanged when there is nothing to split). */
export function withNotesParagraphs(pptx: Buffer): Buffer {
  const entries = listZipEntries(pptx)
  if (!entries.some((e) => NOTES_PART_RE.test(e.name))) return pptx
  const parts: Array<{ name: string; content: Buffer | string }> = []
  let changed = false
  for (const e of entries) {
    const data = entryData(pptx, e)
    if (!data) return pptx
    if (!NOTES_PART_RE.test(e.name)) {
      parts.push({ name: e.name, content: data })
      continue
    }
    const xml = data.toString('utf8')
    const next = notesParagraphsXml(xml)
    if (next !== xml) changed = true
    parts.push({ name: e.name, content: next })
  }
  return changed ? createZipBuffer(parts) : pptx
}
