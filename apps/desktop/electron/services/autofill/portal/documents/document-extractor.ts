import { closeSync, openSync, readSync, statSync } from 'fs'
import { extname } from 'path'
import { inflateRawSync, inflateSync } from 'zlib'

const MAX_FILE_READ_BYTES = 8 * 1024 * 1024
const MAX_OUTPUT_CHARS = 35_000
const MAX_ZIP_ENTRY_BYTES = 12 * 1024 * 1024
const MAX_ZIP_TOTAL_BYTES = 24 * 1024 * 1024
const MAX_PDF_STREAM_BYTES = 8 * 1024 * 1024
// Course readings are often 5-12 MB scanned chapters; base64 of 12 MB (~16 MB) fits the bridge buffer
const MAX_BROWSER_FETCH_BYTES = 12 * 1024 * 1024

export type ExtractedDocumentKind = 'pdf' | 'docx' | 'pptx' | 'html' | 'text' | 'unknown'

export interface ExtractedFileResult {
  text: string
  kind: ExtractedDocumentKind
  byteLength: number
}

export interface BrowserAttachmentFetchResult {
  ok: boolean
  mime: string
  base64?: string
  text?: string
  byteLength?: number
  finalUrl?: string
  error?: string
}

/** `maxChars` defaults to the 35,000 cap every existing caller relies on; the whole-document reader
 * (document-reader.ts) passes Infinity. */
export function cleanExtractedText(raw: string, maxChars = MAX_OUTPUT_CHARS): string {
  if (!raw) return ''
  const normalized = raw
    .replace(/\u0000/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (normalized.length <= maxChars) return normalized
  return normalized.slice(0, maxChars).trimEnd()
}

function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    bull: '•',
    copy: '©',
    reg: '®',
    trade: '™'
  }
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    const mapped = named[entity.toLowerCase()]
    return mapped !== undefined ? mapped : match
  })
}

export function extractTextFromHtml(rawHtml: string, maxChars = MAX_OUTPUT_CHARS): string {
  let html = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|aside|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<(li)\b[^>]*>/gi, '\n• ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')

  html = decodeHtmlEntities(html)
  return cleanExtractedText(html, maxChars)
}

export interface ZipEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

function findZipEndOfCentralDirectory(buf: Buffer): number {
  const minPos = Math.max(0, buf.length - 65_557)
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return i
    }
  }
  return -1
}

export function listZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) return []
  const entries: ZipEntry[] = []

  const eocdOffset = findZipEndOfCentralDirectory(buf)
  if (eocdOffset >= 0) {
    const totalEntries = buf.readUInt16LE(eocdOffset + 10)
    const cdSize = buf.readUInt32LE(eocdOffset + 12)
    const cdOffset = buf.readUInt32LE(eocdOffset + 16)
    const cdEnd = Math.min(buf.length, cdOffset + cdSize)

    let pos = cdOffset
    for (let i = 0; i < totalEntries && pos + 46 <= cdEnd; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break
      const compressionMethod = buf.readUInt16LE(pos + 10)
      const compressedSize = buf.readUInt32LE(pos + 20)
      const uncompressedSize = buf.readUInt32LE(pos + 24)
      const nameLen = buf.readUInt16LE(pos + 28)
      const extraLen = buf.readUInt16LE(pos + 30)
      const commentLen = buf.readUInt16LE(pos + 32)
      const localHeaderOffset = buf.readUInt32LE(pos + 42)
      if (pos + 46 + nameLen > buf.length) break
      const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset
      })
      pos += 46 + nameLen + extraLen + commentLen
    }
    return entries
  }

  // Fallback: scan local file headers if EOCD is missing/truncated
  let pos = 0
  while (pos + 30 <= buf.length && entries.length < 500) {
    if (buf.readUInt32LE(pos) !== 0x04034b50) break
    const flags = buf.readUInt16LE(pos + 6)
    const compressionMethod = buf.readUInt16LE(pos + 8)
    const compressedSize = buf.readUInt32LE(pos + 18)
    const uncompressedSize = buf.readUInt32LE(pos + 22)
    const nameLen = buf.readUInt16LE(pos + 26)
    const extraLen = buf.readUInt16LE(pos + 28)
    if ((flags & 0x08) !== 0 && compressedSize === 0) break
    if (pos + 30 + nameLen + extraLen + compressedSize > buf.length) break
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8')
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset: pos
    })
    pos += 30 + nameLen + extraLen + compressedSize
  }
  return entries
}

function readZipEntryBuffer(buf: Buffer, entry: ZipEntry, remainingBudget: number): Buffer | null {
  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > buf.length) return null
  if (buf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) return null

  const localNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26)
  const localExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28)
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataStart < 0 || dataEnd > buf.length || dataEnd < dataStart) return null

  const maxOut = Math.min(MAX_ZIP_ENTRY_BYTES, remainingBudget)
  if (maxOut <= 0) return null

  const compressed = buf.subarray(dataStart, dataEnd)
  try {
    if (entry.compressionMethod === 0) {
      return compressed.length <= maxOut ? compressed : compressed.subarray(0, maxOut)
    }
    if (entry.compressionMethod === 8) {
      return inflateRawSync(compressed, { maxOutputLength: maxOut })
    }
  } catch {
    return null
  }
  return null
}

function extractNumericSuffix(pathStr: string): number {
  const m = pathStr.match(/(\d+)(?=\.xml$)/i)
  return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER
}

function extractWordXmlText(xml: string): string {
  const withStructure = xml
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/gi, '\n')
    .replace(/<\/w:tc>/gi, ' | ')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(withStructure)
}

export function extractDocxFromEntries(buf: Buffer, entries: ZipEntry[], maxChars = MAX_OUTPUT_CHARS): string {
  const headerEntries = entries
    .filter((e) => /^word\/header\d*\.xml$/i.test(e.name))
    .sort((a, b) => extractNumericSuffix(a.name) - extractNumericSuffix(b.name))
  const docEntry = entries.find((e) => e.name.toLowerCase() === 'word/document.xml')
  const noteEntries = entries
    .filter((e) => /^word\/(?:footnotes|endnotes)\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  const ordered = [...headerEntries, ...(docEntry ? [docEntry] : []), ...noteEntries]
  if (ordered.length === 0) return ''

  let budget = MAX_ZIP_TOTAL_BYTES
  const parts: string[] = []
  for (const entry of ordered) {
    const raw = readZipEntryBuffer(buf, entry, budget)
    if (!raw) continue
    budget -= raw.length
    const text = extractWordXmlText(raw.toString('utf8')).trim()
    if (text) parts.push(text)
    if (budget <= 0) break
  }

  return cleanExtractedText(parts.join('\n\n'), maxChars)
}

function extractDrawingMlText(xml: string): string {
  // Preserve paragraph boundaries (<a:p>) and extract <a:t> text runs & <a:br/> breaks
  const paragraphs: string[] = []
  const paraRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi
  let pMatch: RegExpExecArray | null
  while ((pMatch = paraRegex.exec(xml)) !== null) {
    const inner = pMatch[1]
    const tokens: string[] = []
    const tokenRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/gi
    let tMatch: RegExpExecArray | null
    while ((tMatch = tokenRegex.exec(inner)) !== null) {
      if (tMatch[1] !== undefined) {
        tokens.push(decodeHtmlEntities(tMatch[1]))
      } else {
        tokens.push('\n')
      }
    }
    const line = tokens.join('').trim()
    if (line) paragraphs.push(line)
  }

  if (paragraphs.length > 0) {
    return paragraphs.join('\n')
  }

  // Fallback if slide XML has <a:t> outside <a:p>
  const runs: string[] = []
  const runRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi
  let rMatch: RegExpExecArray | null
  while ((rMatch = runRegex.exec(xml)) !== null) {
    const t = decodeHtmlEntities(rMatch[1]).trim()
    if (t) runs.push(t)
  }
  return runs.join('\n')
}

export function extractPptxFromEntries(buf: Buffer, entries: ZipEntry[], maxChars = MAX_OUTPUT_CHARS): string {
  const slideEntries = entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
    .sort((a, b) => extractNumericSuffix(a.name) - extractNumericSuffix(b.name))

  const notesByNum = new Map<number, ZipEntry>()
  const extraNotes: ZipEntry[] = []
  for (const e of entries) {
    if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(e.name)) {
      const n = extractNumericSuffix(e.name)
      if (Number.isFinite(n)) notesByNum.set(n, e)
      else extraNotes.push(e)
    }
  }

  let budget = MAX_ZIP_TOTAL_BYTES
  const sections: string[] = []
  const usedNotes = new Set<number>()

  for (const slide of slideEntries) {
    const slideNum = extractNumericSuffix(slide.name)
    const raw = readZipEntryBuffer(buf, slide, budget)
    if (!raw) continue
    budget -= raw.length
    const slideText = extractDrawingMlText(raw.toString('utf8')).trim()

    let noteText = ''
    const matchingNote = notesByNum.get(slideNum)
    if (matchingNote && budget > 0) {
      usedNotes.add(slideNum)
      const noteRaw = readZipEntryBuffer(buf, matchingNote, budget)
      if (noteRaw) {
        budget -= noteRaw.length
        noteText = extractDrawingMlText(noteRaw.toString('utf8')).trim()
      }
    }

    if (slideText || noteText) {
      const label = Number.isFinite(slideNum) ? `Slide ${slideNum}` : 'Slide'
      const combined = [
        `[${label}]`,
        slideText,
        noteText ? `Notes: ${noteText}` : ''
      ]
        .filter(Boolean)
        .join('\n')
      sections.push(combined)
    }
    if (budget <= 0) break
  }

  // Include any remaining notes slides that didn't match a slide index
  const remainingNotes = [
    ...[...notesByNum.entries()]
      .filter(([num]) => !usedNotes.has(num))
      .sort((a, b) => a[0] - b[0])
      .map(([, entry]) => entry),
    ...extraNotes
  ]
  for (const note of remainingNotes) {
    if (budget <= 0) break
    const raw = readZipEntryBuffer(buf, note, budget)
    if (!raw) continue
    budget -= raw.length
    const text = extractDrawingMlText(raw.toString('utf8')).trim()
    if (text) {
      const num = extractNumericSuffix(note.name)
      sections.push(`[Slide ${Number.isFinite(num) ? num : ''} Notes]\n${text}`.replace('  ', ' '))
    }
  }

  return cleanExtractedText(sections.join('\n\n'), maxChars)
}

function decodePdfLiteralString(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    i++
    if (i >= raw.length) break
    const next = raw[i]
    switch (next) {
      case 'n':
        out += '\n'
        break
      case 'r':
        out += '\r'
        break
      case 't':
        out += '\t'
        break
      case 'b':
        out += '\b'
        break
      case 'f':
        out += '\f'
        break
      case '(':
      case ')':
      case '\\':
        out += next
        break
      case '\r':
        if (raw[i + 1] === '\n') i++
        break
      case '\n':
        break
      default:
        if (next >= '0' && next <= '7') {
          let oct = next
          if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') {
            oct += raw[++i]
            if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') {
              oct += raw[++i]
            }
          }
          const code = parseInt(oct, 8) & 0xff
          out += String.fromCharCode(code)
        } else {
          out += next
        }
        break
    }
  }
  return out
}

function decodePdfHexTarget(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '')
  if (!clean) return ''
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean
  if (padded.length >= 4 && padded.length % 4 === 0) {
    let out = ''
    for (let i = 0; i < padded.length; i += 4) {
      const cp = parseInt(padded.slice(i, i + 4), 16)
      if (cp === 0xfeff && i === 0) continue
      if (cp > 0) out += String.fromCharCode(cp)
    }
    return out
  }
  let out = ''
  for (let i = 0; i < padded.length; i += 2) {
    const code = parseInt(padded.slice(i, i + 2), 16)
    if (code > 0) out += String.fromCharCode(code)
  }
  return out
}

function parseToUnicodeCMap(streamText: string, cmap: Map<string, string>): void {
  if (!streamText.includes('beginbfchar') && !streamText.includes('beginbfrange')) return
  const bfCharRegex = /beginbfchar([\s\S]*?)endbfchar/g
  let m: RegExpExecArray | null
  while ((m = bfCharRegex.exec(streamText)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let pm: RegExpExecArray | null
    while ((pm = pairRegex.exec(m[1])) !== null) {
      const src = pm[1].toUpperCase()
      const dst = decodePdfHexTarget(pm[2])
      if (dst && cmap.size < 8000) cmap.set(src, dst)
    }
  }

  const bfRangeRegex = /beginbfrange([\s\S]*?)endbfrange/g
  while ((m = bfRangeRegex.exec(streamText)) !== null) {
    const rangeRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let rm: RegExpExecArray | null
    while ((rm = rangeRegex.exec(m[1])) !== null) {
      const width = rm[1].length
      const start = parseInt(rm[1], 16)
      const end = parseInt(rm[2], 16)
      const baseCode = parseInt(rm[3], 16)
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 512) {
        continue
      }
      for (let code = start; code <= end && cmap.size < 8000; code++) {
        const key = code.toString(16).toUpperCase().padStart(width, '0')
        const target = baseCode + (code - start)
        if (target > 0 && target <= 0xffff) {
          cmap.set(key, String.fromCharCode(target))
        }
      }
    }
  }
}

function decodePdfHexString(hexRaw: string, cmap: Map<string, string>): string {
  const clean = hexRaw.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  if (!clean) return ''
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean

  // UTF-16BE BOM
  if (padded.startsWith('FEFF') && padded.length >= 8 && padded.length % 4 === 0) {
    return decodePdfHexTarget(padded)
  }

  // Try ToUnicode CMap lookup (2-byte codes first, then 1-byte codes)
  if (cmap.size > 0) {
    if (padded.length % 4 === 0) {
      let mapped = ''
      let hits = 0
      const count = padded.length / 4
      for (let i = 0; i < padded.length; i += 4) {
        const key = padded.slice(i, i + 4)
        const val = cmap.get(key)
        if (val !== undefined) {
          mapped += val
          hits++
        } else {
          const cp = parseInt(key, 16)
          if (cp >= 32 && cp <= 126) mapped += String.fromCharCode(cp)
        }
      }
      if (hits > 0 && hits >= count * 0.4) return mapped
    }
    if (padded.length % 2 === 0) {
      let mapped = ''
      let hits = 0
      const count = padded.length / 2
      for (let i = 0; i < padded.length; i += 2) {
        const key = padded.slice(i, i + 2)
        const val = cmap.get(key)
        if (val !== undefined) {
          mapped += val
          hits++
        } else {
          const cp = parseInt(key, 16)
          if (cp >= 32 && cp <= 126) mapped += String.fromCharCode(cp)
        }
      }
      if (hits > 0 && hits >= count * 0.4) return mapped
    }
  }

  // Null-padded UTF-16BE ASCII (e.g. 00480065006C006C006F)
  if (padded.length >= 4 && padded.length % 4 === 0) {
    let nullHighBytes = 0
    for (let i = 0; i < padded.length; i += 4) {
      if (padded[i] === '0' && padded[i + 1] === '0') nullHighBytes++
    }
    if (nullHighBytes >= (padded.length / 4) * 0.7) {
      return decodePdfHexTarget(padded)
    }
  }

  // Standard 1-byte WinAnsi / PDFDocEncoding
  let out = ''
  for (let i = 0; i < padded.length; i += 2) {
    const code = parseInt(padded.slice(i, i + 2), 16)
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      out += String.fromCharCode(code)
    }
  }
  return out
}

type PdfToken =
  | { type: 'str'; value: string }
  | { type: 'hex'; value: string }
  | { type: 'num'; value: number }
  | { type: 'array'; items: PdfToken[] }
  | { type: 'op'; value: string }

function extractTextFromPdfContentStream(content: string, cmap: Map<string, string>): string {
  if (!content.includes('BT')) return ''
  const chunks: string[] = []
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g
  let btMatch: RegExpExecArray | null

  while ((btMatch = btRegex.exec(content)) !== null) {
    const block = btMatch[1]
    const tokens = tokenizePdfTextBlock(block)
    const operands: PdfToken[] = []
    let blockOut = ''
    let lastTmY: number | null = null

    for (const tok of tokens) {
      if (tok.type !== 'op') {
        operands.push(tok)
        continue
      }
      const op = tok.value
      if (op === 'Tj' || op === "'" || op === '"') {
        if (op === "'" || op === '"') blockOut += '\n'
        const strTok = operands[operands.length - 1]
        if (strTok?.type === 'str') {
          blockOut += decodePdfLiteralString(strTok.value)
        } else if (strTok?.type === 'hex') {
          blockOut += decodePdfHexString(strTok.value, cmap)
        }
      } else if (op === 'TJ') {
        const arrTok = operands[operands.length - 1]
        if (arrTok?.type === 'array') {
          for (const item of arrTok.items) {
            if (item.type === 'str') {
              blockOut += decodePdfLiteralString(item.value)
            } else if (item.type === 'hex') {
              blockOut += decodePdfHexString(item.value, cmap)
            } else if (item.type === 'num' && item.value <= -120) {
              if (blockOut && !blockOut.endsWith(' ') && !blockOut.endsWith('\n')) {
                blockOut += ' '
              }
            }
          }
        }
      } else if (op === 'T*') {
        blockOut += '\n'
      } else if (op === 'Td' || op === 'TD') {
        const ty = operands.length >= 1 && operands[operands.length - 1].type === 'num'
          ? (operands[operands.length - 1] as { type: 'num'; value: number }).value
          : 0
        const tx = operands.length >= 2 && operands[operands.length - 2].type === 'num'
          ? (operands[operands.length - 2] as { type: 'num'; value: number }).value
          : 0
        if (Math.abs(ty) >= 2) {
          blockOut += '\n'
        } else if (Math.abs(tx) >= 2 && blockOut && !blockOut.endsWith(' ') && !blockOut.endsWith('\n')) {
          blockOut += ' '
        }
      } else if (op === 'Tm' && operands.length >= 6) {
        const yTok = operands[operands.length - 1]
        if (yTok.type === 'num') {
          if (lastTmY !== null && Math.abs(yTok.value - lastTmY) >= 2) {
            blockOut += '\n'
          } else if (lastTmY !== null && blockOut && !blockOut.endsWith(' ') && !blockOut.endsWith('\n')) {
            blockOut += ' '
          }
          lastTmY = yTok.value
        }
      }
      operands.length = 0
    }

    const cleanedBlock = blockOut.trim()
    if (cleanedBlock) chunks.push(cleanedBlock)
  }

  return chunks.join('\n')
}

function tokenizePdfTextBlock(block: string): PdfToken[] {
  const tokens: PdfToken[] = []
  let i = 0
  const len = block.length

  const readToken = (): PdfToken | null => {
    while (i < len) {
      const c = block[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\0') {
        i++
        continue
      }
      if (c === '%') {
        while (i < len && block[i] !== '\n' && block[i] !== '\r') i++
        continue
      }
      break
    }
    if (i >= len) return null

    const ch = block[i]

    // Literal string (...) supporting balanced nested parens and backslash escapes
    if (ch === '(') {
      i++
      let depth = 1
      let val = ''
      while (i < len && depth > 0) {
        const c = block[i++]
        if (c === '\\' && i < len) {
          val += c + block[i++]
        } else if (c === '(') {
          depth++
          val += c
        } else if (c === ')') {
          depth--
          if (depth > 0) val += c
        } else {
          val += c
        }
      }
      return { type: 'str', value: val }
    }

    // Hex string <...> (skip << dictionary delimiter)
    if (ch === '<') {
      if (block[i + 1] === '<') {
        i += 2
        return { type: 'op', value: '<<' }
      }
      i++
      let hex = ''
      while (i < len && block[i] !== '>') {
        hex += block[i++]
      }
      if (i < len && block[i] === '>') i++
      return { type: 'hex', value: hex }
    }

    if (ch === '>' && block[i + 1] === '>') {
      i += 2
      return { type: 'op', value: '>>' }
    }

    // Array [...]
    if (ch === '[') {
      i++
      const items: PdfToken[] = []
      while (i < len) {
        while (i < len && /\s/.test(block[i])) i++
        if (i >= len || block[i] === ']') {
          if (block[i] === ']') i++
          break
        }
        const sub = readToken()
        if (!sub) break
        items.push(sub)
      }
      return { type: 'array', items }
    }

    if (ch === ']') {
      i++
      return null
    }

    // Name /FontName
    if (ch === '/') {
      let name = block[i++]
      while (i < len && !/[\s()<>[\]{}/%]/.test(block[i])) {
        name += block[i++]
      }
      return { type: 'op', value: name }
    }

    // Number or operator word
    let word = ''
    while (i < len && !/[\s()<>[\]{}/%]/.test(block[i])) {
      word += block[i++]
    }
    if (!word) {
      i++
      return null
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { type: 'num', value: Number(word) }
    }
    return { type: 'op', value: word }
  }

  while (i < len && tokens.length < 120_000) {
    const tok = readToken()
    if (tok) tokens.push(tok)
  }
  return tokens
}

function isReadablePdfText(text: string): boolean {
  if (text.length < 4) return false
  let printable = 0
  let lettersOrDigits = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 9 || code === 10 || (code >= 32 && code <= 126) || (code >= 160 && code <= 0x206f)) {
      printable++
    }
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122)
    ) {
      lettersOrDigits++
    }
  }
  return printable / text.length >= 0.8 && lettersOrDigits >= 3
}

function extractTextFromPdf(buf: Buffer): string {
  try {
    const raw = buf.toString('latin1')
    const decodedStreams: string[] = []
    const cmap = new Map<string, string>()

    const streamKeywordRegex = /\bstream\r?\n/g
    let match: RegExpExecArray | null
    let totalDecodedBytes = 0

    while ((match = streamKeywordRegex.exec(raw)) !== null) {
      if (totalDecodedBytes > 20 * 1024 * 1024) break

      const dataStart = match.index + match[0].length
      const endIdx = raw.indexOf('endstream', dataStart)
      if (endIdx < 0) break

      // Inspect the preceding dictionary header for Filter / Subtype hints
      const dictLookbackStart = Math.max(0, match.index - 1024)
      const before = raw.slice(dictLookbackStart, match.index)
      const dictStart = before.lastIndexOf('<<')
      const dict = dictStart >= 0 ? before.slice(dictStart) : before

      streamKeywordRegex.lastIndex = endIdx + 9

      // Skip image/font-binary/unsupported-filter streams
      if (/\/Subtype\s*\/Image\b/i.test(dict)) continue
      if (/\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/i.test(dict)) continue

      let dataEnd = endIdx
      while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)) {
        dataEnd--
      }
      if (dataEnd <= dataStart) continue

      const slice = buf.subarray(dataStart, dataEnd)
      const isFlate = /\/FlateDecode\b|\/Fl\b/.test(dict)
      const hasOtherFilter = /\/Filter\b/.test(dict) && !isFlate

      if (hasOtherFilter) continue

      let streamBuf: Buffer | null = null
      if (isFlate) {
        try {
          streamBuf = inflateSync(slice, { maxOutputLength: MAX_PDF_STREAM_BYTES })
        } catch {
          try {
            streamBuf = inflateRawSync(slice, { maxOutputLength: MAX_PDF_STREAM_BYTES })
          } catch {
            streamBuf = null
          }
        }
      } else {
        streamBuf = slice.length <= MAX_PDF_STREAM_BYTES ? slice : slice.subarray(0, MAX_PDF_STREAM_BYTES)
      }

      if (!streamBuf || streamBuf.length === 0) continue
      totalDecodedBytes += streamBuf.length
      const text = streamBuf.toString('latin1')

      if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
        parseToUnicodeCMap(text, cmap)
      }
      if (text.includes('BT')) {
        decodedStreams.push(text)
      }
    }

    if (decodedStreams.length === 0) return ''

    const extractedParts: string[] = []
    let accLen = 0
    for (const streamText of decodedStreams) {
      const part = extractTextFromPdfContentStream(streamText, cmap)
      if (part && isReadablePdfText(part)) {
        extractedParts.push(part)
        accLen += part.length
        if (accLen >= MAX_OUTPUT_CHARS * 1.2) break
      }
    }

    const joined = cleanExtractedText(extractedParts.join('\n\n'))
    return isReadablePdfText(joined) ? joined : ''
  } catch {
    return ''
  }
}

export function detectKind(buf: Buffer, filenameOrMime: string): ExtractedDocumentKind {
  const hint = (filenameOrMime || '').toLowerCase()

  // Magic-byte detection takes precedence for binary PDF / ZIP-OOXML (handles extensionless LMS download URLs)
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'pdf'
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) {
    if (hint.includes('.pptx') || hint.includes('presentationml')) return 'pptx'
    if (hint.includes('.docx') || hint.includes('wordprocessingml')) return 'docx'
    const entries = listZipEntries(buf)
    if (entries.some((e) => e.name.toLowerCase() === 'word/document.xml')) return 'docx'
    if (entries.some((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))) return 'pptx'
  }

  const cleanPath = hint.split(/[?#]/)[0]
  if (hint.includes('application/pdf') || cleanPath.endsWith('.pdf')) return 'pdf'
  if (hint.includes('wordprocessingml') || cleanPath.endsWith('.docx')) return 'docx'
  if (hint.includes('presentationml') || cleanPath.endsWith('.pptx')) return 'pptx'
  if (hint.includes('text/html') || hint.includes('xhtml') || cleanPath.endsWith('.html') || cleanPath.endsWith('.htm')) {
    return 'html'
  }
  if (
    hint.includes('text/plain') ||
    hint.includes('text/markdown') ||
    hint.includes('text/csv') ||
    hint.includes('application/json') ||
    cleanPath.endsWith('.txt') ||
    cleanPath.endsWith('.md') ||
    cleanPath.endsWith('.csv') ||
    cleanPath.endsWith('.json')
  ) {
    return 'text'
  }

  // Sniff HTML vs plain text if buffer looks UTF-8 printable
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart().toLowerCase()
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<body')) {
    return 'html'
  }
  if (isMostlyUtf8Text(buf.subarray(0, Math.min(buf.length, 2048)))) {
    return 'text'
  }
  return 'unknown'
}

export function isMostlyUtf8Text(sample: Buffer): boolean {
  if (sample.length === 0) return false
  let suspicious = 0
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i]
    if (b === 0 || (b < 9) || (b > 13 && b < 32)) {
      suspicious++
    }
  }
  return suspicious / sample.length < 0.05
}

/**
 * Pure Node/TypeScript universal document text extractor (zero external npm dependencies).
 * Supports `.txt`, `.md`, `.csv`, `.html`, `.docx`, `.pptx`, and `.pdf` buffers.
 * Never throws; returns `''` for unsupported or image-only documents.
 */
/** True for hosts a course document should never be fetched from (loopback, LAN, link-local). */
export function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return h.includes(':')
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** Document file signatures: PDF, OOXML zip (docx/pptx/xlsx), legacy Office (doc/ppt). */
export function looksLikeDocumentBytes(buf: Buffer): boolean {
  if (buf.length < 8) return false
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return true
  if (buf.readUInt32LE(0) === 0x04034b50) return true
  return buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
}

/**
 * Plain-text exports (Google Slides `export/txt`) are documents too: declared text/plain, readable
 * UTF-8 with no binary bytes, and not an HTML page (a sign-in or error page is never accepted). Pure.
 */
export function looksLikePlainTextDocument(buf: Buffer, mime: string): boolean {
  if (!/^text\/plain$/i.test(mime) || buf.length < 40) return false
  const head = buf.subarray(0, 4096)
  if (head.includes(0)) return false
  const text = head.toString('utf8').trimStart()
  if (/^<(?:!doctype|html|head|body)\b/i.test(text)) return false
  return true
}

/**
 * An address that is itself a document: a file by its extension, or a shared-document link the app
 * can fetch as one (`toDirectDocumentUrl`). Decided by the address alone, before anything is opened.
 */
export function isDocumentAddress(url: string): boolean {
  if (toDirectDocumentUrl(url)) return true
  try {
    return /\.(pdf|docx|pptx|txt|rtf)$/i.test(new URL(url).pathname)
  } catch {
    return false
  }
}

/**
 * Fetches a course document hosted on ANOTHER site than the portal tab (cloud-storage / CDN signed
 * links). No cookies or session are sent. Only https, never private/LAN hosts, ≤12 MB, and the
 * result is accepted only if its bytes are a real document — an HTML login or error page is
 * rejected, so a link that needs the student's session simply fails and is reported.
 */
/**
 * Instructors often keep the real instructions/rubric in a cloud document linked from the LMS page
 * ("Final Project Instructions Google Doc"). The link opens an editor/viewer page, not the file;
 * these standard share-link forms map to the providers' own file-download addresses so the file can
 * be read (when it's shared publicly — otherwise the fetch reports that it needs sign-in).
 * Returns null for anything that isn't a recognised share link.
 */
export function toDirectDocumentUrl(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase()
  if (host === 'docs.google.com') {
    const m = u.pathname.match(/^\/(document|presentation|spreadsheets)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,})/)
    if (!m) return null
    if (m[1] === 'document') return `https://docs.google.com/document/d/${m[2]}/export?format=docx`
    // Slides as plain text: a deck's .pptx export carries every image (often > 12 MB — live 2026-12-10,
    // lecture decks were skipped); the text export holds all slide text at a few KB
    if (m[1] === 'presentation') return `https://docs.google.com/presentation/d/${m[2]}/export/txt`
    return null // spreadsheets: no reader for them yet
  }
  if (host === 'drive.google.com') {
    const id = u.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,})/)?.[1] || u.searchParams.get('id')
    return id && /^[A-Za-z0-9_-]{10,}$/.test(id) ? `https://drive.google.com/uc?export=download&id=${id}` : null
  }
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    if (!/^\/(?:s|scl\/fi)\//.test(u.pathname)) return null
    u.searchParams.set('dl', '1')
    return u.href
  }
  return null
}

/** Hosts whose links are shared documents (used to spot instruction docs among a page's links). */
export const SHARED_DOCUMENT_HOST_REGEX =
  /^https:\/\/(?:docs\.google\.com\/(?:document|presentation)|drive\.google\.com\/(?:file|open)|(?:www\.)?dropbox\.com\/(?:s|scl\/fi)\/)/i

export async function fetchPublicDocument(url: string, signal?: AbortSignal): Promise<BrowserAttachmentFetchResult> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return { ok: false, mime: '', error: 'invalid URL' }
  }
  if (parsedUrl.protocol !== 'https:') return { ok: false, mime: '', error: 'not https' }
  if (isPrivateOrLocalHost(parsedUrl.hostname)) return { ok: false, mime: '', error: 'private or local host' }
  const timeout = AbortSignal.timeout(20_000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const res = await fetch(parsedUrl, { redirect: 'follow', credentials: 'omit', signal: combined })
    if (!res.ok) return { ok: false, mime: '', error: `HTTP ${res.status}` }
    const finalHost = new URL(res.url || url).hostname
    if (isPrivateOrLocalHost(finalHost)) return { ok: false, mime: '', error: 'redirected to a private host' }
    const declared = Number(res.headers.get('content-length') || 0)
    if (declared > MAX_BROWSER_FETCH_BYTES) return { ok: false, mime: '', error: `larger than the 12 MB cap` }
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > MAX_BROWSER_FETCH_BYTES) return { ok: false, mime: '', error: `larger than the 12 MB cap` }
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim()
    if (!looksLikeDocumentBytes(buf) && !looksLikePlainTextDocument(buf, mime)) {
      return { ok: false, mime, error: /html/i.test(mime) ? 'returned a web page (likely needs sign-in)' : 'not a document file' }
    }
    return { ok: true, mime, base64: buf.toString('base64'), byteLength: buf.length, finalUrl: res.url || url }
  } catch (err) {
    return { ok: false, mime: '', error: err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120) }
  }
}

export function extractTextFromBuffer(buf: Buffer, filenameOrMime: string): string {
  if (!buf || buf.length === 0) return ''
  try {
    const kind = detectKind(buf, filenameOrMime)
    switch (kind) {
      case 'text':
        return cleanExtractedText(buf.toString('utf8'))
      case 'html':
        return extractTextFromHtml(buf.toString('utf8'))
      case 'docx': {
        const entries = listZipEntries(buf)
        return extractDocxFromEntries(buf, entries)
      }
      case 'pptx': {
        const entries = listZipEntries(buf)
        return extractPptxFromEntries(buf, entries)
      }
      case 'pdf':
        return extractTextFromPdf(buf)
      default:
        return ''
    }
  } catch {
    return ''
  }
}

/**
 * Read and extract clean text from a local file path.
 * Caps file reads at 8 MB and caps extracted output text at 35,000 characters.
 */
export function extractTextFromFile(filePath: string): ExtractedFileResult {
  try {
    const stats = statSync(filePath)
    if (!stats.isFile() || stats.size <= 0) {
      return { text: '', kind: 'unknown', byteLength: 0 }
    }
    const bytesToRead = Math.min(stats.size, MAX_FILE_READ_BYTES)
    const buf = Buffer.alloc(bytesToRead)
    const fd = openSync(filePath, 'r')
    try {
      let totalRead = 0
      while (totalRead < bytesToRead) {
        const n = readSync(fd, buf, totalRead, bytesToRead - totalRead, totalRead)
        if (n <= 0) break
        totalRead += n
      }
      const actualBuf = totalRead === bytesToRead ? buf : buf.subarray(0, totalRead)
      const extHint = extname(filePath) || filePath
      const kind = detectKind(actualBuf, extHint)
      // If a ZIP-based file exceeded 8 MB and was truncated, avoid misparsing a broken archive
      if ((kind === 'docx' || kind === 'pptx') && stats.size > MAX_FILE_READ_BYTES) {
        return { text: '', kind, byteLength: stats.size }
      }
      const text = extractTextFromBuffer(actualBuf, extHint).slice(0, MAX_OUTPUT_CHARS)
      return { text, kind, byteLength: actualBuf.length }
    } finally {
      closeSync(fd)
    }
  } catch {
    return { text: '', kind: 'unknown', byteLength: 0 }
  }
}

/**
 * Build a synchronous IIFE script for `executeInLockedTab` (AppleScript `execute javascript`
 * runs synchronously on Chrome/Safari and does not await Promises).
 * Uses synchronous `XMLHttpRequest` with `overrideMimeType('text/plain; charset=x-user-defined')`
 * so same-origin authenticated LMS attachments (PDF/DOCX/PPTX/HTML/TXT) are fetched with full
 * session cookies intact, capped at 12 MB, returning JSON `{ ok, mime, base64?, text?, byteLength?, finalUrl?, error? }`.
 */
export function buildBrowserAttachmentFetchScript(url: string): string {
  const safeUrl = JSON.stringify(url)
  const maxBytes = MAX_BROWSER_FETCH_BYTES
  return `(function(){
  try {
    var target = new URL(${safeUrl}, window.location.href);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return JSON.stringify({ ok: false, mime: '', error: 'Unsupported protocol' });
    }
    if (target.origin !== window.location.origin) {
      return JSON.stringify({ ok: false, mime: '', error: 'Cross-origin attachment skipped for sync XHR' });
    }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', target.href, false);
    if (xhr.overrideMimeType) {
      xhr.overrideMimeType('text/plain; charset=x-user-defined');
    }
    xhr.send(null);
    if (xhr.status < 200 || xhr.status >= 300) {
      return JSON.stringify({ ok: false, mime: '', error: 'HTTP ' + xhr.status, finalUrl: xhr.responseURL || target.href });
    }
    var mime = (xhr.getResponseHeader('content-type') || '').split(';')[0].trim().toLowerCase();
    var contentLen = parseInt(xhr.getResponseHeader('content-length') || '0', 10);
    if (contentLen && contentLen > ${maxBytes}) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', finalUrl: xhr.responseURL || target.href });
    }
    var raw = xhr.responseText || '';
    var len = raw.length;
    if (len === 0) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Empty response', finalUrl: xhr.responseURL || target.href });
    }
    if (len > ${maxBytes}) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', byteLength: len, finalUrl: xhr.responseURL || target.href });
    }
    var b0 = raw.charCodeAt(0) & 0xff;
    var b1 = len > 1 ? (raw.charCodeAt(1) & 0xff) : 0;
    var b2 = len > 2 ? (raw.charCodeAt(2) & 0xff) : 0;
    var b3 = len > 3 ? (raw.charCodeAt(3) & 0xff) : 0;
    var isPdfMagic = (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46);
    var isZipMagic = (b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05));
    var isTextMime = !isPdfMagic && !isZipMagic && /^(text\\/|application\\/(json|xml|xhtml\\+xml))/.test(mime);
    if (isTextMime && typeof TextDecoder !== 'undefined') {
      var bytes = new Uint8Array(len);
      for (var k = 0; k < len; k++) {
        bytes[k] = raw.charCodeAt(k) & 0xff;
      }
      var decoded = new TextDecoder('utf-8').decode(bytes);
      return JSON.stringify({
        ok: true,
        mime: mime || 'text/plain',
        text: decoded.slice(0, 400000),
        byteLength: len,
        finalUrl: xhr.responseURL || target.href
      });
    }
    var chunks = [];
    var CHUNK = 0x8000;
    for (var i = 0; i < len; i += CHUNK) {
      var end = Math.min(len, i + CHUNK);
      var arr = new Array(end - i);
      for (var j = i; j < end; j++) {
        arr[j - i] = raw.charCodeAt(j) & 0xff;
      }
      chunks.push(String.fromCharCode.apply(null, arr));
    }
    return JSON.stringify({
      ok: true,
      mime: mime || 'application/octet-stream',
      base64: btoa(chunks.join('')),
      byteLength: len,
      finalUrl: xhr.responseURL || target.href
    });
  } catch (err) {
    return JSON.stringify({ ok: false, mime: '', error: String(err && err.message ? err.message : err) });
  }
})()`
}
