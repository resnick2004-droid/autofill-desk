import { mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { deflateRawSync } from 'zlib'
import { Type, type Schema } from '@google/genai'
import type { PortalDeliverableKind, PortalDeliverableSummary, WritingVoiceProfile } from '@copilot/shared'
import type { DomPageSnapshot } from '../browser/types'
import { parseSolverJsonWithRepair } from '../calc-engine'
import { generateStructuredJson } from '../llm-router'
import { buildWritingVoiceBlock } from '../voice-engine'

export interface DeliverableDetectionResult {
  isDeliverablePage: boolean
  kind: PortalDeliverableKind
  hasFileUpload: boolean
  hasOnlyCommentInputs: boolean
  requiresRecording: boolean
  reason: string
}

export interface DeliverableSlideSpec {
  heading: string
  bullets: string[]
  speakerNotes: string
}

export interface DeliverableSectionSpec {
  heading: string
  paragraphs: string[]
}

export interface DeliverableBlueprint {
  title: string
  subtitle: string
  kind: PortalDeliverableKind
  slides: DeliverableSlideSpec[]
  sections: DeliverableSectionSpec[]
  citations: string[]
  humanStepsRemaining: string[]
}

const COMMENT_FIELD_RE =
  /\b(comment|comments|note to instructor|optional note|message to instructor|submission comment|additional notes?|add a comment)\b/i
const PRESENTATION_RE =
  /\b(powerpoint|pptx|slide\s*deck|slides?|presentation|keynote|pitch\s*deck|google\s*slides)\b/i
const PAPER_RE =
  /\b(essay|research\s*paper|term\s*paper|report|literature\s*review|case\s*study|memo|docx|word\s*document|written\s*paper|reflection\s*paper)\b/i
const RECORDING_RE =
  /\b(video\s*recording|record\s+(a\s+)?(video|presentation|yourself|audio)|panopto|bongo|voicethread|narrated|spoken\s*presentation|5-minute\s*spoken)\b/i
const FILE_UPLOAD_TEXT_RE =
  /\b(add\s+a\s+file|upload\s+(your\s+)?(file|submission|slides?|paper|deck|document)|drop\s+files?\s+here|accepted\s+file\s+types|\.pptx|\.docx|\.pdf)\b/i

/**
 * Universal non-form deliverable detector (zero hardcoded LMS selectors).
 * Identifies file-upload / presentation / paper dropboxes so the form-filler NEVER
 * misfills the optional "Comments" textarea with a whole assignment.
 */
export function detectDeliverablePage(
  snapshot: DomPageSnapshot,
  meta?: { titleHint?: string; itemTypeHint?: string }
): DeliverableDetectionResult {
  const combinedText = `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''} ${snapshot.title} ${snapshot.documentText.slice(0, 8000)}`
  const hasFileInputInText =
    FILE_UPLOAD_TEXT_RE.test(combinedText) ||
    Boolean((snapshot as DomPageSnapshot & { hasFileUpload?: boolean }).hasFileUpload)

  const actionableFields = snapshot.fields || []
  const hasOnlyCommentInputs =
    actionableFields.length === 0 ||
    actionableFields.every(
      (f) =>
        (f.kind === 'textarea' || f.kind === 'contenteditable' || f.kind === 'text') &&
        COMMENT_FIELD_RE.test(`${f.label} ${f.placeholder || ''}`)
    )

  const wantsSlides = PRESENTATION_RE.test(combinedText)
  const wantsPaper = PAPER_RE.test(combinedText)
  const requiresRecording = RECORDING_RE.test(combinedText)

  let kind: PortalDeliverableKind = 'project'
  if (wantsSlides && wantsPaper) kind = 'mixed'
  else if (wantsSlides) kind = 'presentation'
  else if (wantsPaper) kind = 'paper'

  const hasPerQuestionQuiz = (snapshot.stepSubmitGroups?.length ?? 0) > 0
  const isDeliverablePage =
    !hasPerQuestionQuiz &&
    hasFileInputInText &&
    hasOnlyCommentInputs &&
    (wantsSlides || wantsPaper || actionableFields.length <= 2)

  return {
    isDeliverablePage,
    kind,
    hasFileUpload: hasFileInputInText,
    hasOnlyCommentInputs,
    requiresRecording,
    reason: isDeliverablePage
      ? `Detected file-upload ${kind} deliverable — blocked Dropbox Comments misfill.`
      : 'Standard interactive form page.'
  }
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node ZIP Builder (valid standard ZIP with DEFLATE + CRC32)
// Produces real .pptx and .docx files with zero external npm dependencies!
// ---------------------------------------------------------------------------
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function createZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const dataBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8')
    const compressed = deflateRawSync(dataBuf)
    const crc = crc32(dataBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed
    localHeader.writeUInt16LE(0, 6) // Flags
    localHeader.writeUInt16LE(8, 8) // Compression method: DEFLATE
    localHeader.writeUInt16LE(0, 10) // Mod time
    localHeader.writeUInt16LE(0, 12) // Mod date
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(dataBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central dir header signature
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(dataBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function xmlEsc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// ---------------------------------------------------------------------------
// Valid OOXML PowerPoint (.pptx) Builder (Opens cleanly in PowerPoint/Keynote/Slides)
// ---------------------------------------------------------------------------
export function buildPptxBuffer(bp: DeliverableBlueprint): Buffer {
  const allSlides: Array<{ title: string; bullets: string[]; isCover?: boolean }> = [
    {
      title: bp.title,
      bullets: [bp.subtitle || 'Prepared Assignment Presentation'],
      isCover: true
    },
    ...bp.slides.map((s) => ({ title: s.heading, bullets: s.bullets }))
  ]
  if (bp.citations.length > 0) {
    allSlides.push({ title: 'References', bullets: bp.citations })
  }

  const entries: Array<{ name: string; content: string }> = []

  const contentTypesSlides = allSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('')

  entries.push({
    name: '[Content_Types].xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
      `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
      contentTypesSlides +
      `</Types>`
  })

  entries.push({
    name: '_rels/.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
      `</Relationships>`
  })

  const sldIdLst = allSlides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
    .join('')
  entries.push({
    name: 'ppt/presentation.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:sldIdLst>${sldIdLst}</p:sldIdLst>` +
      `<p:sldSz cx="12192000" cy="6858000"/>` +
      `<p:notesSz cx="6858000" cy="9144000"/>` +
      `</p:presentation>`
  })

  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    ...allSlides.map(
      (_, i) =>
        `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
  ].join('')
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`
  })

  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
      `</p:sldMaster>`
  })

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `</p:sldLayout>`
  })

  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
      `</Relationships>`
  })

  for (let i = 0; i < allSlides.length; i++) {
    const s = allSlides[i]
    const bgHex = s.isCover ? '0F172A' : 'FFFFFF'
    const titleHex = s.isCover ? 'F8FAFC' : '0F172A'
    const bodyHex = s.isCover ? 'CBD5E1' : '334155'
    const bulletXml = s.bullets
      .map(
        (b) =>
          `<a:p><a:pPr marL="228600"><a:spcBef><a:spcPts val="1000"/></a:spcBef></a:pPr>` +
          `<a:r><a:rPr lang="en-US" sz="${s.isCover ? '2200' : '1900'}"><a:solidFill><a:srgbClr val="${bodyHex}"/></a:solidFill></a:rPr>` +
          `<a:t>${xmlEsc(s.isCover ? b : `•  ${b}`)}</a:t></a:r></a:p>`
      )
      .join('')

    entries.push({
      name: `ppt/slides/slide${i + 1}.xml`,
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld>` +
        `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
        `<p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        `<p:sp>` +
        `<p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="685800" y="${s.isCover ? '1900000' : '457200'}"/><a:ext cx="10820400" cy="1100000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${s.isCover ? '4000' : '3000'}" b="1"><a:solidFill><a:srgbClr val="${titleHex}"/></a:solidFill></a:rPr><a:t>${xmlEsc(s.title)}</a:t></a:r></a:p></p:txBody>` +
        `</p:sp>` +
        `<p:sp>` +
        `<p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="685800" y="${s.isCover ? '3300000' : '1650000'}"/><a:ext cx="10820400" cy="4600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${bulletXml}</p:txBody>` +
        `</p:sp>` +
        `</p:spTree></p:cSld></p:sld>`
    })

    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
        `</Relationships>`
    })
  }

  return createZipBuffer(entries)
}

// ---------------------------------------------------------------------------
// Valid OOXML Word Document (.docx) Builder (Opens cleanly in Word/Pages/Docs)
// ---------------------------------------------------------------------------
export function buildDocxBuffer(bp: DeliverableBlueprint): Buffer {
  const paras: string[] = [
    `<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>${xmlEsc(bp.title)}</w:t></w:r></w:p>`,
    bp.subtitle
      ? `<w:p><w:r><w:rPr><w:i/><w:sz w:val="24"/></w:rPr><w:t>${xmlEsc(bp.subtitle)}</w:t></w:r></w:p>`
      : ''
  ]

  for (const sec of bp.sections) {
    paras.push(
      `<w:p><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>${xmlEsc(sec.heading)}</w:t></w:r></w:p>`
    )
    for (const p of sec.paragraphs) {
      paras.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`)
    }
  }

  if (bp.citations.length > 0) {
    paras.push(`<w:p><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>References</w:t></w:r></w:p>`)
    for (const cite of bp.citations) {
      paras.push(`<w:p><w:r><w:t xml:space="preserve">• ${xmlEsc(cite)}</w:t></w:r></w:p>`)
    }
  }

  return createZipBuffer([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `</Types>`
    },
    {
      name: '_rels/.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `</Relationships>`
    },
    {
      name: 'word/document.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body>${paras.filter(Boolean).join('')}</w:body></w:document>`
    }
  ])
}

export function buildSpeakerScriptMarkdown(bp: DeliverableBlueprint): string {
  const lines: string[] = [
    `# ${bp.title} — Teleprompter Speaker Script`,
    bp.subtitle ? `_${bp.subtitle}_` : '',
    '',
    '## Remaining Manual Steps Before Submission',
    ...bp.humanStepsRemaining.map((s, idx) => `${idx + 1}. ${s}`),
    '',
    '---',
    ''
  ]
  bp.slides.forEach((s, idx) => {
    lines.push(`## Slide ${idx + 1}: ${s.heading}`, '', s.speakerNotes || s.bullets.join(' '), '', '')
  })
  if (bp.citations.length > 0) {
    lines.push('## References', ...bp.citations.map((c) => `- ${c}`), '')
  }
  return lines.join('\n')
}

function sanitizeFileName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 72) || 'Assignment Deliverable'
  )
}

/**
 * Writes ready-to-review deliverables (.pptx, .docx, Teleprompter Speaker Script) to disk
 * and returns a clean UI summary object.
 */
export function writeDeliverableFiles(
  bp: DeliverableBlueprint,
  courseName: string,
  baseDir?: string
): PortalDeliverableSummary {
  const root = baseDir || join(homedir(), 'Documents', 'AutoFill Deliverables')
  const folderName = sanitizeFileName(`${courseName ? `${courseName} - ` : ''}${bp.title}`)
  const folderPath = join(root, folderName)
  mkdirSync(folderPath, { recursive: true })

  const safeTitle = sanitizeFileName(bp.title)
  const files: PortalDeliverableSummary['files'] = []

  if (bp.slides.length > 0 && (bp.kind === 'presentation' || bp.kind === 'mixed' || bp.kind === 'project')) {
    const pptxPath = join(folderPath, `${safeTitle} - Slides.pptx`)
    writeFileSync(pptxPath, buildPptxBuffer(bp))
    files.push({ label: 'Slide Deck (.pptx)', path: pptxPath, kind: 'pptx' })

    const scriptPath = join(folderPath, `${safeTitle} - Speaker Script.md`)
    writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
    files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })
  }

  if (bp.sections.length > 0 && (bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project')) {
    const docxPath = join(folderPath, `${safeTitle} - Paper.docx`)
    writeFileSync(docxPath, buildDocxBuffer(bp))
    files.push({ label: 'Paper Draft (.docx)', path: docxPath, kind: 'docx' })
  }

  return {
    kind: bp.kind,
    folderPath,
    files,
    humanSteps: bp.humanStepsRemaining
  }
}

const DELIVERABLE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          heading: { type: Type.STRING },
          bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
          speakerNotes: { type: Type.STRING }
        },
        required: ['heading', 'bullets', 'speakerNotes']
      }
    },
    sections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          heading: { type: Type.STRING },
          paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ['heading', 'paragraphs']
      }
    },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'sections', 'citations', 'humanStepsRemaining']
}

export async function generateDeliverableFromPage(params: {
  apiKey: string
  backupApiKey?: string
  course: string
  assignmentTitle: string
  detection: DeliverableDetectionResult
  snapshot: DomPageSnapshot
  writingVoice?: WritingVoiceProfile
  userContext?: string
  signal: AbortSignal
  baseDir?: string
}): Promise<PortalDeliverableSummary> {
  const { apiKey, backupApiKey, course, assignmentTitle, detection, snapshot, writingVoice, userContext, signal, baseDir } =
    params

  const voiceBlock = writingVoice ? buildWritingVoiceBlock(writingVoice, snapshot.documentText).block : ''
  const systemInstruction = `You are the Academic Deliverable Builder inside AutoFill Desk. Read the assignment rubric and instructions carefully and produce a thorough, ready-to-submit deliverable blueprint as strict JSON.
- If kind is "presentation" or "mixed": produce 6-8 substantive slides (concise bullets + natural conversational speakerNotes for a teleprompter).
- If kind is "paper" or "mixed": produce 4-6 well-structured essay/report sections with complete paragraphs.
- Always include credible academic/policy citations when requested, and a clear 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally (e.g., review slides, record video if required, upload file).`

  const promptText = [
    `Course: ${course}`,
    `Assignment: ${assignmentTitle}`,
    `Deliverable Kind: ${detection.kind}${detection.requiresRecording ? ' (also requires student recording)' : ''}`,
    userContext ? `\n<student_notes>\n${userContext}\n</student_notes>` : '',
    voiceBlock ? `\n${voiceBlock}` : '',
    `\n<assignment_page_rubric>\n${snapshot.documentText.slice(0, 14_000)}\n</assignment_page_rubric>`,
    `\nGenerate the complete JSON blueprint now.`
  ]
    .filter(Boolean)
    .join('\n')

  const res = await generateStructuredJson({
    apiKey,
    backupApiKey,
    tier: 'deep',
    taskRole: 'deliverable',
    systemInstruction,
    promptText,
    geminiSchema: DELIVERABLE_SCHEMA,
    thinkingLevel: 'MEDIUM',
    maxOutputTokens: 12_000,
    signal
  })

  const { parsed } = parseSolverJsonWithRepair(res.text)
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<DeliverableBlueprint>
  const blueprint: DeliverableBlueprint = {
    title: (typeof obj.title === 'string' && obj.title.trim()) || assignmentTitle || 'Assignment Deliverable',
    subtitle: (typeof obj.subtitle === 'string' && obj.subtitle.trim()) || course,
    kind: detection.kind,
    slides: Array.isArray(obj.slides) ? obj.slides : [],
    sections: Array.isArray(obj.sections) ? obj.sections : [],
    citations: Array.isArray(obj.citations) ? obj.citations : [],
    humanStepsRemaining:
      Array.isArray(obj.humanStepsRemaining) && obj.humanStepsRemaining.length > 0
        ? obj.humanStepsRemaining
        : [
            'Review the generated files in your AutoFill Deliverables folder.',
            ...(detection.requiresRecording
              ? ['Record your presentation using the included Teleprompter Speaker Script.']
              : []),
            'Upload the final file on the assignment submission page.'
          ]
  }

  return writeDeliverableFiles(blueprint, course, baseDir)
}

