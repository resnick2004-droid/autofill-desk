/**
 * The text of a .docx or .pptx as a reader sees its LINES, for the messy-format checks
 * (eval/messy-format.ts). OOXML breaks lines only with elements: a paragraph (`<w:p>`, `<a:p>`) or a
 * break (`<w:br/>`, `<w:cr/>`, `<a:br/>`). A raw line feed inside a text run (`<w:t>`, `<a:t>`) is
 * not a line break; Word and PowerPoint show it as a space. The app's own extractor
 * (portal/documents/document-extractor.ts) keeps such raw line feeds, which is right for reading course
 * material but would let a paragraph whose list was squeezed into one run pass as "separate lines".
 * So here every whitespace run inside a text run becomes one space, and only the elements break
 * lines.
 *
 * Order: .docx body (word/document.xml); .pptx slide 1 text, slide 1 notes, slide 2 text, … (notes
 * lines prefixed "Notes: " on their first line, like the app's extractor).
 *
 * Node only (zip + inflate); no file system, no network.
 */
import { inflateRawSync } from 'node:zlib'
import { listZipEntries, type ZipEntry } from '../portal/documents/document-extractor'

const MAX_ENTRY_BYTES = 16 * 1024 * 1024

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

function decodeXmlText(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Text of one OOXML part: `prefix` w or a; paragraphs and breaks become line feeds, nothing else. */
function partText(xml: string, prefix: 'w' | 'a'): string {
  const lines: string[] = []
  const paraRe = new RegExp(`<${prefix}:p\\b[^>]*?(?:/>|>([\\s\\S]*?)</${prefix}:p>)`, 'g')
  const tokRe = new RegExp(`<${prefix}:t\\b[^>]*>([\\s\\S]*?)</${prefix}:t>|<${prefix}:(?:br|cr)\\b[^>]*/>|<${prefix}:tab\\b[^>]*/>`, 'g')
  let p: RegExpExecArray | null
  while ((p = paraRe.exec(xml)) !== null) {
    let line = ''
    let t: RegExpExecArray | null
    tokRe.lastIndex = 0
    const inner = p[1] || ''
    while ((t = tokRe.exec(inner)) !== null) {
      if (t[1] !== undefined) line += decodeXmlText(t[1]).replace(/\s+/g, ' ')
      else if (/:tab\b/.test(t[0])) line += ' '
      else line += '\n'
    }
    lines.push(line.replace(/ *\n */g, '\n').trim())
  }
  return lines.filter((l) => l.length > 0).join('\n')
}

const numberOf = (name: string): number => Number(/(\d+)\.xml$/i.exec(name)?.[1] ?? Number.MAX_SAFE_INTEGER)

/** Lines of a .docx or .pptx as rendered ('' when unreadable). */
export function officeLinesText(buf: Buffer, format: 'docx' | 'pptx'): string {
  let entries: ZipEntry[] = []
  try {
    entries = listZipEntries(buf)
  } catch {
    return ''
  }
  if (format === 'docx') {
    const doc = entries.find((e) => e.name.toLowerCase() === 'word/document.xml')
    const xml = doc ? readEntry(buf, doc) : null
    return xml ? partText(xml, 'w') : ''
  }
  const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name)).sort((a, b) => numberOf(a.name) - numberOf(b.name))
  const notes = new Map(entries.filter((e) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(e.name)).map((e) => [numberOf(e.name), e]))
  const out: string[] = []
  for (const s of slides) {
    const xml = readEntry(buf, s)
    if (xml) out.push(partText(xml, 'a'))
    const n = notes.get(numberOf(s.name))
    const nx = n ? readEntry(buf, n) : null
    const nt = nx ? partText(nx, 'a') : ''
    if (nt) out.push(`Notes: ${nt}`)
  }
  return out.filter(Boolean).join('\n')
}
