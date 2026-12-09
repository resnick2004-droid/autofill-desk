import { mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { deflateRawSync } from 'zlib'
import { Type, type Schema } from '@google/genai'
import type {
  PortalDeliverableKind,
  PortalDeliverableSummary,
  PortalWorkLane,
  WritingVoiceProfile
} from '@copilot/shared'
import type { DomPageSnapshot } from '../browser/types'
import { parseSolverJsonWithRepair } from '../calc-engine'
import { detectProviderFromKey, generateStructuredJson } from '../llm-router'
import { isMockSolverEnabled } from '../mock-solver'
import {
  computeRateLimitWaitMs,
  isRateLimitError,
  isTransientOverload,
  waitWithCountdown
} from '../rate-limit'
import { buildWritingVoiceBlock, countWords, polishWithVoiceFidelity } from '../voice-engine'

export interface DeliverableDetectionResult {
  isDeliverablePage: boolean
  kind: PortalDeliverableKind
  hasFileUpload: boolean
  hasOnlyCommentInputs: boolean
  requiresRecording: boolean
  isProctoredExam: boolean
  requiresProctoring: boolean
  reason: string
}

export interface WorkLaneClassification {
  workLane: PortalWorkLane
  appPartHint: string
  studentPartHint: string
}

export type DeliverableSlideLayout = 'bullets' | 'two-column' | 'callout' | 'table'

export interface DeliverableSlideSpec {
  heading: string
  bullets: string[]
  speakerNotes: string
  kicker?: string
  layout?: DeliverableSlideLayout
  callout?: string
  rightColumn?: string[]
  tableRows?: string[][]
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
const PROCTORED_OR_STUDENT_ONLY_RE =
  /\b(proctor(?:ed|ing|io)?|lockdown\s*browser|respondus|honorlock|examplify|examsoft|proctoru|webcam\s*monitor(?:ing|ed)?|launch\s+lockdown|requires\s+proctoring|in-?person\s+(?:final\s+)?(?:exam|midterm|test|assessment)|oral\s+exam|physical\s+lab|wet\s+lab|sso\s+sign-?in|sign-?in\s+wall|login\s+wall)\b/i
const SLIDE_DECK_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|\bslides\b|keynote|pitch\s*deck|google\s*slides)\b/i
const PRESENTATION_RE =
  /\b(powerpoint|\.pptx\b|pptx|slide\s*deck|slides?|presentation|keynote|pitch\s*deck|google\s*slides)\b/i
const PAPER_RE =
  /\b(essay|research\s*paper|term\s*paper|lab\s*report|report|literature\s*review|case\s*study|memo|\.docx\b|docx|\.pdf\b|word\s*document|written\s*paper|reflection\s*paper)\b/i
const PAPER_UPLOAD_META_RE =
  /\b(file\s+upload|dropbox|essay|research\s*paper|term\s*paper|lab\s*report|case\s*study|literature\s*review|written\s*paper|reflection\s*paper|\.docx\b|\.pdf\b)\b/i
const RECORDING_RE =
  /\b(video\s*(?:recording|assignment|submission|pitch|reflection|response)|record\s+(?:a\s+)?(?:video|presentation|yourself|audio)|webcam\s*record(?:er|ing)?|record\s+from\s+webcam|panopto|bongo|\bflip\b|flipgrid|voicethread|narrated|spoken\s*(?:presentation|pitch)|audio\s*reflection|5-minute\s*spoken|\.mp4\b|\.mov\b|\.webm\b|\.m4a\b|\.mp3\b)\b/i
const FILE_UPLOAD_TEXT_RE =
  /\b(add\s+a\s+file|upload\s+(?:your\s+)?(?:file|submission|slides?|paper|deck|document|video|audio|recording)|drop\s+files?\s+here|accepted\s+file\s+types|\.pptx|\.docx|\.pdf|\.mp4|\.mov)\b/i
const INTERACTIVE_TEXT_TYPE_RE =
  /\b(discussion\s*(?:board|post|forum)?|bulletin\s*(?:post|board)?|online\s+quiz|timed\s+quiz|multiple\s+choice|adaptive\s+module|homework|problem\s+set|checkpoint)\b/i

/**
 * Universal 3-Lane Work-Splitting classifier (zero LMS or vendor hardcoding).
 * Categorizes any university task into:
 * - `student-only`: Proctored/LockDown/in-person exams, physical labs, or SSO walls
 * - `copilot-prep`: Video/audio recordings, slide presentations, or file-upload papers/reports
 * - `fillable`: Interactive online homework, quizzes, adaptive modules, discussions, short answers
 */
export function classifyWorkLaneFromMetadata(item: {
  title: string
  itemType?: string
  summary?: string
  importanceReason?: string
}): WorkLaneClassification {
  const titleAndType = `${item.title || ''} ${item.itemType || ''}`
  const hay = `${titleAndType} ${item.summary || ''} ${item.importanceReason || ''}`

  if (PROCTORED_OR_STUDENT_ONLY_RE.test(hay)) {
    return {
      workLane: 'student-only',
      appPartHint: 'Prepares study guide & formula sheet',
      studentPartHint: 'Take proctored/in-person exam personally'
    }
  }

  const wantsSlideDeck = SLIDE_DECK_RE.test(hay)
  const wantsPresentation = PRESENTATION_RE.test(hay)
  const wantsRecording = RECORDING_RE.test(hay)
  const wantsPaperUpload = PAPER_UPLOAD_META_RE.test(hay)

  if (wantsRecording && !wantsSlideDeck && !PAPER_RE.test(titleAndType)) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Writes Teleprompter script & cue sheet',
      studentPartHint: 'Record video/audio & upload file'
    }
  }

  if (wantsPresentation) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Builds .pptx slides & Teleprompter script',
      studentPartHint: 'Review slides, present or record & upload'
    }
  }

  if (wantsPaperUpload && !INTERACTIVE_TEXT_TYPE_RE.test(item.itemType || '')) {
    return {
      workLane: 'copilot-prep',
      appPartHint: 'Drafts formatted .docx paper & citations',
      studentPartHint: 'Review draft & upload final file'
    }
  }

  return {
    workLane: 'fillable',
    appPartHint: 'Solves & fills answers (Review First)',
    studentPartHint: 'Review filled answers & submit (or switch to Auto-Submit)'
  }
}

/**
 * Universal non-form deliverable & proctored-exam detector (zero hardcoded LMS selectors).
 * Identifies proctored/LockDown exams, video/audio recording tasks, and file-upload / presentation /
 * paper dropboxes so the form-filler NEVER touches LockDown exams or misfills optional "Comments" boxes.
 */
export function detectDeliverablePage(
  snapshot: DomPageSnapshot,
  meta?: { titleHint?: string; itemTypeHint?: string }
): DeliverableDetectionResult {
  const combinedText = `${meta?.titleHint || ''} ${meta?.itemTypeHint || ''} ${snapshot.title} ${snapshot.documentText.slice(0, 8000)}`
  const actionableFields = snapshot.fields || []
  const hasPerQuestionQuiz = (snapshot.stepSubmitGroups?.length ?? 0) > 0
  const hasOnlyCommentInputs =
    actionableFields.length === 0 ||
    actionableFields.every(
      (f) =>
        (f.kind === 'textarea' || f.kind === 'contenteditable' || f.kind === 'text') &&
        COMMENT_FIELD_RE.test(`${f.label} ${f.placeholder || ''}`)
    )

  // 1. Proctored / LockDown Browser / In-Person Exam safety gate (checked FIRST!)
  const isProctoredExam =
    !hasPerQuestionQuiz &&
    actionableFields.length <= 3 &&
    PROCTORED_OR_STUDENT_ONLY_RE.test(combinedText) &&
    !/\b(sso\s+sign-?in|sign-?in\s+wall|login\s+wall)\b/i.test(snapshot.title)

  if (isProctoredExam) {
    return {
      isDeliverablePage: true,
      kind: 'study-guide',
      hasFileUpload: false,
      hasOnlyCommentInputs,
      requiresRecording: false,
      isProctoredExam: true,
      requiresProctoring: true,
      reason:
        'Detected proctored / LockDown exam — blocked form-filler & Launch button; preparing study guide only.'
    }
  }

  const hasFileInputInText =
    FILE_UPLOAD_TEXT_RE.test(combinedText) ||
    Boolean((snapshot as DomPageSnapshot & { hasFileUpload?: boolean }).hasFileUpload)

  const wantsSlides = PRESENTATION_RE.test(combinedText)
  const wantsExplicitDeck = SLIDE_DECK_RE.test(combinedText)
  const wantsPaper = PAPER_RE.test(combinedText)
  const requiresRecording = RECORDING_RE.test(combinedText)

  let kind: PortalDeliverableKind = 'project'
  if (wantsSlides && wantsPaper) {
    kind = 'mixed'
  } else if (requiresRecording && !wantsExplicitDeck && !wantsPaper) {
    kind = 'video-script'
  } else if (wantsSlides) {
    kind = 'presentation'
  } else if (wantsPaper) {
    kind = 'paper'
  }

  const isVideoRecordingDeliverable =
    !hasPerQuestionQuiz && hasOnlyCommentInputs && kind === 'video-script' && requiresRecording

  const isFileUploadDeliverable =
    !hasPerQuestionQuiz &&
    hasFileInputInText &&
    hasOnlyCommentInputs &&
    (wantsSlides || wantsPaper || requiresRecording || actionableFields.length <= 2)

  const isDeliverablePage = isVideoRecordingDeliverable || isFileUploadDeliverable

  return {
    isDeliverablePage,
    kind,
    hasFileUpload: hasFileInputInText,
    hasOnlyCommentInputs,
    requiresRecording,
    isProctoredExam: false,
    requiresProctoring: false,
    reason: isVideoRecordingDeliverable
      ? 'Detected video/audio recording assignment — blocked Comments misfill; writing Teleprompter script & cue sheet.'
      : isDeliverablePage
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
// Publication-Grade OOXML PowerPoint (.pptx) Builder
// 16:9 Widescreen Academic Design System + 4 Visual Layouts + Native Speaker Notes
// Opens cleanly in PowerPoint, Keynote, and Google Slides with zero dependencies.
// ---------------------------------------------------------------------------
interface RenderedSlideSpec {
  title: string
  kicker?: string
  bullets: string[]
  speakerNotes: string
  layout: DeliverableSlideLayout
  callout?: string
  rightColumn?: string[]
  tableRows?: string[][]
  isCover?: boolean
  isReferences?: boolean
}

function buildThemeXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AutoFill Academic">` +
    `<a:themeElements>` +
    `<a:clrScheme name="Academic Slate">` +
    `<a:dk1><a:srgbClr val="0F172A"/></a:dk1>` +
    `<a:lt1><a:srgbClr val="F8FAFC"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="1E293B"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="E2E8F0"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="2563EB"/></a:accent1>` +
    `<a:accent2><a:srgbClr val="38BDF8"/></a:accent2>` +
    `<a:accent3><a:srgbClr val="0EA5E9"/></a:accent3>` +
    `<a:accent4><a:srgbClr val="334155"/></a:accent4>` +
    `<a:accent5><a:srgbClr val="64748B"/></a:accent5>` +
    `<a:accent6><a:srgbClr val="0F766E"/></a:accent6>` +
    `<a:hlink><a:srgbClr val="2563EB"/></a:hlink>` +
    `<a:folHlink><a:srgbClr val="4F46E5"/></a:folHlink>` +
    `</a:clrScheme>` +
    `<a:fontScheme name="Academic Clean">` +
    `<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>` +
    `<a:fmtScheme name="Academic Clean">` +
    `<a:fillStyleLst>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `</a:fillStyleLst>` +
    `<a:lnStyleLst>` +
    `<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `<a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>` +
    `</a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
    `</a:bgFillStyleLst>` +
    `</a:fmtScheme>` +
    `</a:themeElements>` +
    `<a:objectDefaults/>` +
    `<a:extraClrSchemeLst/>` +
    `</a:theme>`
  )
}

function buildRectShapeXml(
  id: number,
  name: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  fillHex: string | null,
  opts?: { borderHex?: string; borderW?: number; round?: boolean }
): string {
  const geom = opts?.round
    ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 4200"/></a:avLst></a:prstGeom>`
    : `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
  const fill = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`
  const ln = opts?.borderHex
    ? `<a:ln w="${opts.borderW ?? 12700}"><a:solidFill><a:srgbClr val="${opts.borderHex}"/></a:solidFill></a:ln>`
    : `<a:ln><a:noFill/></a:ln>`
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>${geom}${fill}${ln}</p:spPr>` +
    `</p:sp>`
  )
}

function buildTextBoxXml(
  id: number,
  name: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  paragraphsXml: string,
  opts?: { anchor?: 't' | 'ctr' | 'b'; lIns?: number; rIns?: number; tIns?: number; bIns?: number }
): string {
  const anchorAttr = opts?.anchor ? ` anchor="${opts.anchor}"` : ''
  const lIns = opts?.lIns ?? 91440
  const rIns = opts?.rIns ?? 91440
  const tIns = opts?.tIns ?? 45720
  const bIns = opts?.bIns ?? 45720
  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" rIns="${rIns}" tIns="${tIns}" bIns="${bIns}"${anchorAttr}/><a:lstStyle/>${paragraphsXml}</p:txBody>` +
    `</p:sp>`
  )
}

function buildPlainParaXml(
  text: string,
  opts: {
    sz: number
    colorHex: string
    bold?: boolean
    italic?: boolean
    font?: string
    algn?: 'l' | 'ctr' | 'r'
    spcBef?: number
    spcAft?: number
    linePct?: number
  }
): string {
  const font = opts.font || 'Calibri'
  const algnAttr = opts.algn ? ` algn="${opts.algn}"` : ''
  const spcBef = opts.spcBef ? `<a:spcBef><a:spcPts val="${opts.spcBef}"/></a:spcBef>` : ''
  const spcAft = opts.spcAft ? `<a:spcAft><a:spcPts val="${opts.spcAft}"/></a:spcAft>` : ''
  const lnSpc = opts.linePct ? `<a:lnSpc><a:spcPct val="${opts.linePct}"/></a:lnSpc>` : ''
  const pPr = algnAttr || spcBef || spcAft || lnSpc ? `<a:pPr${algnAttr}>${lnSpc}${spcBef}${spcAft}</a:pPr>` : ''
  const bAttr = opts.bold ? ' b="1"' : ''
  const iAttr = opts.italic ? ' i="1"' : ''
  return (
    `<a:p>${pPr}` +
    `<a:r><a:rPr lang="en-US" sz="${opts.sz}"${bAttr}${iAttr}>` +
    `<a:solidFill><a:srgbClr val="${opts.colorHex}"/></a:solidFill>` +
    `<a:latin typeface="${font}"/>` +
    `</a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`
  )
}

function buildBulletListXml(
  items: string[],
  opts: {
    sz: number
    colorHex: string
    markerHex: string
    marker?: string
    spcBef?: number
    linePct?: number
  }
): string {
  const marker = opts.marker ?? '▸  '
  const clean = items.map((b) => String(b || '').replace(/^[•▪▸\-–—*]\s*/, '').trim()).filter(Boolean)
  if (clean.length === 0) {
    return buildPlainParaXml('', { sz: opts.sz, colorHex: opts.colorHex })
  }
  return clean
    .map((item, idx) => {
      const spcBef = idx === 0 ? 0 : (opts.spcBef ?? 1000)
      const lnSpc = `<a:lnSpc><a:spcPct val="${opts.linePct ?? 122000}"/></a:lnSpc>`
      return (
        `<a:p><a:pPr marL="240000" indent="-190000">${lnSpc}${spcBef ? `<a:spcBef><a:spcPts val="${spcBef}"/></a:spcBef>` : ''}</a:pPr>` +
        `<a:r><a:rPr lang="en-US" sz="${opts.sz}" b="1"><a:solidFill><a:srgbClr val="${opts.markerHex}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${xmlEsc(marker)}</a:t></a:r>` +
        `<a:r><a:rPr lang="en-US" sz="${opts.sz}"><a:solidFill><a:srgbClr val="${opts.colorHex}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${xmlEsc(item)}</a:t></a:r>` +
        `</a:p>`
      )
    })
    .join('')
}

function pickBulletFontSize(items: string[], compact = false): number {
  const totalChars = items.reduce((sum, s) => sum + s.length, 0)
  if (compact) {
    if (items.length >= 6 || totalChars > 460) return 1300
    if (items.length >= 5 || totalChars > 340) return 1450
    return 1550
  }
  if (items.length >= 6 || totalChars > 560) return 1450
  if (items.length >= 5 || totalChars > 420) return 1600
  return 1750
}

function buildTableGraphicFrameXml(
  id: number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  rawRows: string[][]
): string {
  const trimmedRows = rawRows
    .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
    .filter((r) => r.some(Boolean))
    .slice(0, 6)
  const colCount = Math.min(5, Math.max(2, ...trimmedRows.map((r) => r.length)))
  const normalizedRows = trimmedRows.map((r) => {
    const out = r.slice(0, colCount)
    while (out.length < colCount) out.push('')
    return out
  })

  const baseColW = Math.floor(cx / colCount)
  const gridCols = Array.from({ length: colCount }, (_, idx) => {
    const w = idx === colCount - 1 ? cx - baseColW * (colCount - 1) : baseColW
    return `<a:gridCol w="${w}"/>`
  }).join('')

  const dataRowCount = Math.max(1, normalizedRows.length - 1)
  const headerH = 520000
  const bodyH = Math.max(420000, Math.min(720000, Math.floor((cy - headerH) / dataRowCount)))
  const cellFontSz = colCount >= 4 || normalizedRows.length >= 5 ? 1200 : 1350

  const borderXml = (hex: string): string =>
    `<a:lnL w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnL>` +
    `<a:lnR w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnR>` +
    `<a:lnT w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnT>` +
    `<a:lnB w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:lnB>`

  const rowsXml = normalizedRows
    .map((row, rIdx) => {
      const isHeader = rIdx === 0
      const rowH = isHeader ? headerH : bodyH
      const bgHex = isHeader ? '1E293B' : rIdx % 2 === 1 ? 'FFFFFF' : 'F1F5F9'
      const textHex = isHeader ? 'F8FAFC' : '1E293B'
      const bdrHex = isHeader ? '334155' : 'CBD5E1'
      const cells = row
        .map(
          (cell, cIdx) =>
            `<a:tc>` +
            `<a:txBody><a:bodyPr wrap="square"/><a:lstStyle/>` +
            buildPlainParaXml(cell, {
              sz: isHeader ? cellFontSz + 50 : cellFontSz,
              colorHex: textHex,
              bold: isHeader || cIdx === 0,
              linePct: 112000
            }) +
            `</a:txBody>` +
            `<a:tcPr marL="114300" marR="114300" marT="76200" marB="76200" anchor="ctr">` +
            borderXml(bdrHex) +
            `<a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill>` +
            `</a:tcPr>` +
            `</a:tc>`
        )
        .join('')
      return `<a:tr h="${rowH}">${cells}</a:tr>`
    })
    .join('')

  return (
    `<p:graphicFrame>` +
    `<p:nvGraphicFramePr><p:cNvPr id="${id}" name="Comparison Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${headerH + bodyH * dataRowCount}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${rowsXml}</a:tbl>` +
    `</a:graphicData></a:graphic>` +
    `</p:graphicFrame>`
  )
}

function buildCalloutBannerXml(
  nextId: () => number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  label: string,
  text: string,
  tone: 'light' | 'navy'
): string {
  const isNavy = tone === 'navy'
  const cardBg = isNavy ? '0F172A' : 'EFF6FF'
  const cardBorder = isNavy ? '1E293B' : 'BFDBFE'
  const stripeBg = isNavy ? '38BDF8' : '2563EB'
  const labelHex = isNavy ? '38BDF8' : '1D4ED8'
  const bodyHex = isNavy ? 'F8FAFC' : '0F172A'
  const bodySz = isNavy ? (text.length > 170 ? 1650 : 1850) : text.length > 170 ? 1300 : 1450

  return (
    buildRectShapeXml(nextId(), 'Callout Card', x, y, cx, cy, cardBg, {
      borderHex: cardBorder,
      borderW: 12700,
      round: true
    }) +
    buildRectShapeXml(nextId(), 'Callout Stripe', x, y, 95000, cy, stripeBg) +
    buildTextBoxXml(
      nextId(),
      'Callout Text',
      x + 210000,
      y + 70000,
      cx - 310000,
      cy - 140000,
      buildPlainParaXml(label.toUpperCase(), {
        sz: 1000,
        colorHex: labelHex,
        bold: true,
        spcAft: 300
      }) +
        buildPlainParaXml(text, {
          sz: bodySz,
          colorHex: bodyHex,
          bold: isNavy,
          linePct: 118000
        }),
      { anchor: 'ctr', lIns: 45720, rIns: 45720, tIns: 22860, bIns: 22860 }
    )
  )
}

function buildNotesSlideXml(notesText: string): string {
  const paragraphs = notesText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const parasXml =
    paragraphs.length > 0
      ? paragraphs
          .map(
            (p) =>
              `<a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${xmlEsc(p)}</a:t></a:r></a:p>`
          )
          .join('')
      : `<a:p><a:endParaRPr lang="en-US"/></a:p>`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="1143000" y="685800"/><a:ext cx="4572000" cy="2571750"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:sp>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="685800" y="3657600"/><a:ext cx="5486400" cy="4800600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${parasXml}</p:txBody>` +
    `</p:sp>` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:notes>`
  )
}

function buildContentSlideXml(
  s: RenderedSlideSpec,
  slideIndex: number,
  totalSlides: number,
  deckTitle: string
): string {
  let idSeq = 2
  const nextId = (): number => idSeq++
  const shapes: string[] = []

  // Top slim navy accent bar + sky highlight bar
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Bar', 0, 0, 12192000, 115000, '1E293B'))
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Highlight', 0, 0, 2900000, 115000, '38BDF8'))

  // Uppercase category kicker
  const kickerLabel = (
    s.kicker ||
    (s.isReferences ? 'BIBLIOGRAPHY & SOURCES' : `SECTION ${String(slideIndex).padStart(2, '0')}`)
  ).toUpperCase()
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Kicker',
      685800,
      235000,
      10820400,
      280000,
      buildPlainParaXml(kickerLabel, { sz: 1050, colorHex: '2563EB', bold: true }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Bold dark slate slide title
  const titleSz = s.title.length > 56 ? 2300 : 2650
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Title',
      685800,
      515000,
      10820400,
      740000,
      buildPlainParaXml(s.title, { sz: titleSz, colorHex: '0F172A', bold: true, linePct: 110000 }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Subtle divider line
  shapes.push(buildRectShapeXml(nextId(), 'Header Divider', 685800, 1320000, 10820400, 16000, 'CBD5E1'))

  // Determine effective layout safely
  const hasValidTable =
    Array.isArray(s.tableRows) &&
    s.tableRows.length >= 2 &&
    s.tableRows.some((r) => Array.isArray(r) && r.filter(Boolean).length >= 2)
  const effectiveLayout: DeliverableSlideLayout =
    s.layout === 'table' && !hasValidTable ? 'bullets' : s.layout

  if (s.isReferences) {
    shapes.push(
      buildRectShapeXml(nextId(), 'References Card', 685800, 1520000, 10820400, 4640000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    const refSz = s.bullets.length >= 7 ? 1200 : 1350
    const refParas = s.bullets
      .map((cite, idx) =>
        buildPlainParaXml(cite, {
          sz: refSz,
          colorHex: '334155',
          spcBef: idx === 0 ? 0 : 800,
          linePct: 118000
        })
      )
      .join('')
    shapes.push(
      buildTextBoxXml(nextId(), 'References List', 880000, 1690000, 10420000, 4300000, refParas)
    )
  } else if (effectiveLayout === 'table' && s.tableRows) {
    const hasCallout = Boolean(s.callout?.trim())
    const tableCy = hasCallout ? 3440000 : 4580000
    shapes.push(buildTableGraphicFrameXml(nextId(), 685800, 1540000, 10820400, tableCy, s.tableRows))
    if (hasCallout && s.callout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          5140000,
          10820400,
          1020000,
          'Key Takeaway',
          s.callout.trim(),
          'light'
        )
      )
    }
  } else if (effectiveLayout === 'two-column') {
    const explicitRight = (s.rightColumn || []).map((x) => x.trim()).filter(Boolean)
    const leftItems =
      explicitRight.length > 0
        ? s.bullets
        : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const rightItems =
      explicitRight.length > 0
        ? explicitRight
        : s.bullets.slice(Math.ceil(s.bullets.length / 2))

    // Left white card
    shapes.push(
      buildRectShapeXml(nextId(), 'Left Column Card', 685800, 1520000, 5240000, 4640000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Left Column Header',
        880000,
        1690000,
        4850000,
        300000,
        buildPlainParaXml('CORE ANALYSIS', { sz: 1050, colorHex: '475569', bold: true }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Left Column Bullets',
        880000,
        2030000,
        4850000,
        3960000,
        buildBulletListXml(leftItems, {
          sz: pickBulletFontSize(leftItems, true),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )

    // Right accented card (#EFF6FF with #3B82F6 left stripe)
    shapes.push(
      buildRectShapeXml(nextId(), 'Right Column Card', 6266000, 1520000, 5240200, 4640000, 'EFF6FF', {
        borderHex: 'BFDBFE',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), 'Right Accent Stripe', 6266000, 1520000, 92000, 4640000, '3B82F6'))
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Right Column Header',
        6520000,
        1690000,
        4780000,
        300000,
        buildPlainParaXml('EVIDENCE & IMPLICATIONS', { sz: 1050, colorHex: '1D4ED8', bold: true }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    const rightBodyItems = rightItems.length > 0 ? rightItems : s.callout ? [s.callout] : []
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Right Column Bullets',
        6520000,
        2030000,
        4780000,
        3960000,
        buildBulletListXml(rightBodyItems, {
          sz: pickBulletFontSize(rightBodyItems, true),
          colorHex: '1E293B',
          markerHex: '1D4ED8',
          marker: '▪  ',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
  } else if (effectiveLayout === 'callout') {
    const heroText = (s.callout || s.bullets[0] || s.title).trim()
    const supportingBullets = s.callout ? s.bullets : s.bullets.slice(1)
    shapes.push(
      buildCalloutBannerXml(
        nextId,
        685800,
        1520000,
        10820400,
        1620000,
        'Core Thesis / Framework',
        heroText,
        'navy'
      )
    )
    shapes.push(
      buildRectShapeXml(nextId(), 'Supporting Card', 685800, 3320000, 10820400, 2840000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Supporting Points',
        900000,
        3490000,
        10390000,
        2500000,
        buildBulletListXml(supportingBullets.length > 0 ? supportingBullets : s.bullets, {
          sz: pickBulletFontSize(supportingBullets.length > 0 ? supportingBullets : s.bullets, true),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 900
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
  } else {
    // Default 'bullets' layout (+ optional bottom takeaway pill)
    const hasCallout = Boolean(s.callout?.trim())
    const cardCy = hasCallout ? 3440000 : 4640000
    shapes.push(
      buildRectShapeXml(nextId(), 'Bullets Card', 685800, 1520000, 10820400, cardCy, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Bullets Body',
        900000,
        1710000,
        10390000,
        cardCy - 360000,
        buildBulletListXml(s.bullets, {
          sz: pickBulletFontSize(s.bullets, hasCallout),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: hasCallout ? 900 : 1200
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (hasCallout && s.callout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          5140000,
          10820400,
          1020000,
          'Key Takeaway',
          s.callout.trim(),
          'light'
        )
      )
    }
  }

  // Subtle footer with deck title + slide number (N / Total)
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Footer Title',
      685800,
      6350000,
      9100000,
      320000,
      buildPlainParaXml(deckTitle.slice(0, 88), { sz: 950, colorHex: '64748B' }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Slide Number',
      9900000,
      6350000,
      1606200,
      320000,
      buildPlainParaXml(`${slideIndex + 1} / ${totalSlides}`, {
        sz: 950,
        colorHex: '475569',
        bold: true,
        algn: 'r'
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    shapes.join('') +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}

function buildCoverSlideXml(bp: DeliverableBlueprint, totalSlides: number): string {
  const dateLabel = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const titleSz = bp.title.length > 52 ? 3300 : 3900
  const metaText = `${bp.subtitle || 'Academic Presentation'}  ·  ${totalSlides} Slides  ·  ${dateLabel}`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    // Left teal/sky vertical accent bar (#38BDF8)
    buildRectShapeXml(2, 'Left Accent Bar', 0, 0, 240000, 6858000, '38BDF8') +
    // Subtle dark footer strip
    buildRectShapeXml(3, 'Footer Strip', 240000, 5860000, 11952000, 998000, '1E293B') +
    // Short horizontal accent rule above title
    buildRectShapeXml(4, 'Accent Rule', 880000, 1540000, 1280000, 58000, '38BDF8') +
    // Uppercase cover kicker
    buildTextBoxXml(
      5,
      'Cover Kicker',
      880000,
      1150000,
      10400000,
      320000,
      buildPlainParaXml('ACADEMIC PRESENTATION', { sz: 1200, colorHex: '38BDF8', bold: true }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Large bold white title
    buildTextBoxXml(
      6,
      'Cover Title',
      880000,
      1780000,
      10400000,
      1880000,
      buildPlainParaXml(bp.title, { sz: titleSz, colorHex: 'F8FAFC', bold: true, linePct: 112000 }),
      { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Subtitle
    buildTextBoxXml(
      7,
      'Cover Subtitle',
      880000,
      3820000,
      10000000,
      1180000,
      buildPlainParaXml(bp.subtitle || 'Prepared Assignment Presentation', {
        sz: 1950,
        colorHex: 'CBD5E1',
        linePct: 125000
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Course / date metadata footer
    buildTextBoxXml(
      8,
      'Cover Metadata',
      880000,
      6120000,
      10400000,
      420000,
      buildPlainParaXml(metaText, { sz: 1150, colorHex: '94A3B8' }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}

export function buildPptxBuffer(bp: DeliverableBlueprint): Buffer {
  const allSlides: RenderedSlideSpec[] = [
    {
      title: bp.title,
      bullets: [bp.subtitle || 'Prepared Assignment Presentation'],
      speakerNotes: `Welcome everyone. Today I am presenting "${bp.title}"${bp.subtitle ? ` — ${bp.subtitle}` : ''}. Let's walk through the core thesis, evidence, and key takeaways.`,
      layout: 'bullets',
      isCover: true
    },
    ...bp.slides.map((s) => ({
      title: s.heading,
      kicker: s.kicker,
      bullets: s.bullets,
      speakerNotes: s.speakerNotes || '',
      layout: s.layout || 'bullets',
      callout: s.callout,
      rightColumn: s.rightColumn,
      tableRows: s.tableRows
    }))
  ]
  if (bp.citations.length > 0) {
    allSlides.push({
      title: 'References',
      kicker: 'BIBLIOGRAPHY & SOURCES',
      bullets: bp.citations,
      speakerNotes: 'Here are the primary academic and course references supporting this presentation. Thank you for listening, and I welcome any questions.',
      layout: 'bullets',
      isReferences: true
    })
  }

  const entries: Array<{ name: string; content: string }> = []

  const contentTypesSlides = allSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('')

  const contentTypesNotes = allSlides
    .map((s, i) =>
      s.speakerNotes.trim()
        ? `<Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        : ''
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
      `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>` +
      `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      contentTypesSlides +
      contentTypesNotes +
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
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`)
    .join('')
  entries.push({
    name: 'ppt/presentation.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
      `<p:sldIdLst>${sldIdLst}</p:sldIdLst>` +
      `<p:sldSz cx="12192000" cy="6858000"/>` +
      `<p:notesSz cx="6858000" cy="9144000"/>` +
      `</p:presentation>`
  })

  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>`,
    ...allSlides.map(
      (_, i) =>
        `<Relationship Id="rId${i + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
  ].join('')
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`
  })

  entries.push({
    name: 'ppt/theme/theme1.xml',
    content: buildThemeXml()
  })

  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
      `</p:sldMaster>`
  })

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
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

  entries.push({
    name: 'ppt/notesMasters/notesMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `</p:notesMaster>`
  })

  entries.push({
    name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  for (let i = 0; i < allSlides.length; i++) {
    const s = allSlides[i]
    const slideNum = i + 1
    const hasNotes = Boolean(s.speakerNotes.trim())

    entries.push({
      name: `ppt/slides/slide${slideNum}.xml`,
      content: s.isCover
        ? buildCoverSlideXml(bp, allSlides.length)
        : buildContentSlideXml(s, i, allSlides.length, bp.title)
    })

    entries.push({
      name: `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
        (hasNotes
          ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`
          : '') +
        `</Relationships>`
    })

    if (hasNotes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${slideNum}.xml`,
        content: buildNotesSlideXml(s.speakerNotes.trim())
      })
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        content:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>` +
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>` +
          `</Relationships>`
      })
    }
  }

  return createZipBuffer(entries)
}

// ---------------------------------------------------------------------------
// Publication-Grade OOXML Word Document (.docx) Builder
// Academic Typography: 1-in margins, Georgia/Calibri, 1.35x line spacing,
// Navy Bottom-Bordered Title Header, Bold Heading 1, Hanging-Indent References
// ---------------------------------------------------------------------------
function buildDocxStylesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults>` +
    `<w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/>` +
    `<w:color w:val="1E293B"/>` +
    `<w:sz w:val="22"/><w:szCs w:val="22"/>` +
    `</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:pPr><w:spacing w:after="160" w:line="320" w:lineRule="auto"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:color w:val="1E293B"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title">` +
    `<w:name w:val="Title"/>` +
    `<w:pPr><w:spacing w:before="0" w:after="80" w:line="264" w:lineRule="auto"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:color w:val="0F172A"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle">` +
    `<w:name w:val="Subtitle"/>` +
    `<w:pPr><w:spacing w:before="0" w:after="240" w:line="276" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="8" w:color="1E293B"/></w:pBdr></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:i/><w:color w:val="475569"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1">` +
    `<w:name w:val="heading 1"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120" w:line="276" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:color w:val="0F172A"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Reference">` +
    `<w:name w:val="Reference"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:pPr><w:spacing w:before="0" w:after="120" w:line="300" w:lineRule="auto"/><w:ind w:left="720" w:hanging="720"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:color w:val="1E293B"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>` +
    `</w:style>` +
    `</w:styles>`
  )
}

export function buildDocxBuffer(bp: DeliverableBlueprint): Buffer {
  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  })
  const subtitleLine = [bp.subtitle?.trim(), dateLabel].filter(Boolean).join('  ·  ')

  const paras: string[] = [
    // Title header block with navy bottom rule
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Title"/><w:spacing w:before="0" w:after="60" w:line="264" w:lineRule="auto"/></w:pPr>` +
      `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:color w:val="0F172A"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr><w:t>${xmlEsc(bp.title)}</w:t></w:r>` +
      `</w:p>`,
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Subtitle"/><w:spacing w:before="0" w:after="280" w:line="276" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="10" w:color="1E293B"/></w:pBdr></w:pPr>` +
      `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:i/><w:color w:val="475569"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t>${xmlEsc(subtitleLine)}</w:t></w:r>` +
      `</w:p>`
  ]

  const effectiveSections: DeliverableSectionSpec[] =
    bp.sections.length > 0
      ? bp.sections
      : bp.slides.map((s) => ({
          heading: s.heading,
          paragraphs: [
            ...(s.bullets.length > 0 ? s.bullets.map((b) => `• ${b}`) : []),
            ...(s.speakerNotes ? [s.speakerNotes] : [])
          ]
        }))

  for (const sec of effectiveSections) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/><w:spacing w:before="320" w:after="120" w:line="276" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:color w:val="0F172A"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>${xmlEsc(sec.heading)}</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawP of sec.paragraphs) {
      const text = String(rawP || '').trim()
      if (!text) continue
      const isBullet = /^[•▪▸\-]\s+/.test(text)
      const indXml = isBullet ? `<w:ind w:left="480" w:hanging="240"/>` : ''
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Normal"/><w:spacing w:before="0" w:after="160" w:line="320" w:lineRule="auto"/>${indXml}</w:pPr>` +
          `<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:color w:val="1E293B"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>` +
          `</w:p>`
      )
    }
  }

  if (bp.citations.length > 0) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/><w:spacing w:before="360" w:after="140" w:line="276" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:color w:val="0F172A"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>References</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawCite of bp.citations) {
      const cite = String(rawCite || '').replace(/^[•▪▸\-]\s*/, '').trim()
      if (!cite) continue
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Reference"/><w:spacing w:before="0" w:after="120" w:line="300" w:lineRule="auto"/><w:ind w:left="720" w:hanging="720"/></w:pPr>` +
          `<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:color w:val="1E293B"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr><w:t xml:space="preserve">${xmlEsc(cite)}</w:t></w:r>` +
          `</w:p>`
      )
    }
  }

  const sectPr =
    `<w:sectPr>` +
    `<w:pgSz w:w="12240" w:h="15840"/>` +
    `<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>` +
    `</w:sectPr>`

  return createZipBuffer([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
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
      name: 'word/_rels/document.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`
    },
    {
      name: 'word/styles.xml',
      content: buildDocxStylesXml()
    },
    {
      name: 'word/document.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body>${paras.filter(Boolean).join('')}${sectPr}</w:body></w:document>`
    }
  ])
}

export function buildSpeakerScriptMarkdown(bp: DeliverableBlueprint): string {
  const isVideo = bp.kind === 'video-script'
  const isStudyGuide = bp.kind === 'study-guide'
  const headerSuffix = isStudyGuide
    ? 'Quick-Review Study Cues'
    : 'Teleprompter Speaker Script'
  const cuePrefix = isStudyGuide ? 'Part' : isVideo ? 'Segment' : 'Slide'

  const spokenWords = bp.slides.reduce(
    (sum, s) => sum + countWords(s.speakerNotes || s.bullets.join(' ')),
    0
  )
  const estMinutes = spokenWords >= 60 ? Math.max(1, Math.round(spokenWords / 135)) : 0

  const lines: string[] = [
    `# ${bp.title} — ${headerSuffix}`,
    bp.subtitle ? `_${bp.subtitle}_` : '',
    !isStudyGuide && estMinutes > 0
      ? `**Estimated Delivery:** ~${estMinutes} min (${spokenWords} spoken words at ~135 WPM)`
      : '',
    '',
    '## Remaining Manual Steps Before Submission',
    ...bp.humanStepsRemaining.map((s, idx) => `${idx + 1}. ${s}`),
    '',
    '---',
    ''
  ]
  if (bp.slides.length > 0) {
    bp.slides.forEach((s, idx) => {
      const kickerPrefix = s.kicker ? `[${s.kicker.toUpperCase()}] ` : ''
      lines.push(
        `## ${cuePrefix} ${idx + 1}: ${kickerPrefix}${s.heading}`,
        '',
        s.speakerNotes || s.bullets.join(' '),
        '',
        ''
      )
    })
  } else if (bp.sections.length > 0) {
    bp.sections.forEach((sec, idx) => {
      lines.push(`## ${cuePrefix} ${idx + 1}: ${sec.heading}`, '', sec.paragraphs.join('\n\n'), '', '')
    })
  }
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

  if (bp.kind === 'video-script') {
    if (bp.slides.length > 0 || bp.sections.length > 0) {
      const scriptPath = join(folderPath, `${safeTitle} - Teleprompter Script.md`)
      writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })

      const sheetPath = join(folderPath, `${safeTitle} - Talking Points.docx`)
      writeFileSync(sheetPath, buildDocxBuffer(bp))
      files.push({ label: 'Talking-Points Sheet (.docx)', path: sheetPath, kind: 'docx' })
    }
  } else if (bp.kind === 'study-guide') {
    if (bp.sections.length > 0 || bp.slides.length > 0) {
      const guidePath = join(folderPath, `${safeTitle} - Study Guide.docx`)
      writeFileSync(guidePath, buildDocxBuffer(bp))
      files.push({ label: 'Study Guide & Formulas (.docx)', path: guidePath, kind: 'docx' })

      const cuesPath = join(folderPath, `${safeTitle} - Quick-Review Cues.md`)
      writeFileSync(cuesPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Quick-Review Cues (.md)', path: cuesPath, kind: 'script' })
    }
  } else {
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
  }

  return {
    kind: bp.kind,
    folderPath,
    files,
    humanSteps: bp.humanStepsRemaining
  }
}

const SLIDE_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    kicker: { type: Type.STRING },
    heading: { type: Type.STRING },
    layout: { type: Type.STRING },
    bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
    callout: { type: Type.STRING },
    rightColumn: { type: Type.ARRAY, items: { type: Type.STRING } },
    tableRows: {
      type: Type.ARRAY,
      items: { type: Type.ARRAY, items: { type: Type.STRING } }
    },
    speakerNotes: { type: Type.STRING }
  },
  required: ['heading', 'bullets', 'speakerNotes']
}

const SECTION_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    heading: { type: Type.STRING },
    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['heading', 'paragraphs']
}

const DELIVERABLE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'sections', 'citations', 'humanStepsRemaining']
}

const PRESENTATION_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'citations', 'humanStepsRemaining']
}

const PAPER_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'sections', 'citations']
}

function normalizeSlideLayout(raw: unknown): DeliverableSlideLayout {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (val === 'two-column' || val === 'callout' || val === 'table') return val
  return 'bullets'
}

function normalizeSlideSpec(raw: unknown): DeliverableSlideSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  if (!heading) return null
  const bullets = Array.isArray(r.bullets)
    ? r.bullets.map((b) => String(b ?? '').trim()).filter(Boolean)
    : []
  const speakerNotes = typeof r.speakerNotes === 'string' ? r.speakerNotes.trim() : ''
  const kicker = typeof r.kicker === 'string' && r.kicker.trim() ? r.kicker.trim().slice(0, 48) : undefined
  const callout = typeof r.callout === 'string' && r.callout.trim() ? r.callout.trim() : undefined
  const rightColumn = Array.isArray(r.rightColumn)
    ? r.rightColumn.map((c) => String(c ?? '').trim()).filter(Boolean)
    : undefined
  const tableRows = Array.isArray(r.tableRows)
    ? r.tableRows
        .map((row) =>
          Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
        )
        .filter((row) => row.some(Boolean))
    : undefined
  const layout = normalizeSlideLayout(r.layout)

  return {
    heading,
    bullets,
    speakerNotes,
    ...(kicker ? { kicker } : {}),
    layout,
    ...(callout ? { callout } : {}),
    ...(rightColumn && rightColumn.length > 0 ? { rightColumn } : {}),
    ...(tableRows && tableRows.length >= 2 ? { tableRows } : {})
  }
}

function normalizeSectionSpec(raw: unknown): DeliverableSectionSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  const paragraphs = Array.isArray(r.paragraphs)
    ? r.paragraphs.map((p) => String(p ?? '').trim()).filter(Boolean)
    : []
  if (!heading || paragraphs.length === 0) return null
  return { heading, paragraphs }
}

function mergeUniqueStrings(lists: string[][]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    for (const raw of list) {
      const s = String(raw || '').trim()
      if (!s) continue
      const key = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(s)
    }
  }
  return out
}

function isVoicePolishEligible(writingVoice?: WritingVoiceProfile): writingVoice is WritingVoiceProfile {
  if (!writingVoice) return false
  const legacyEnabled = (writingVoice as WritingVoiceProfile & { enabled?: boolean }).enabled
  if (legacyEnabled === false) return false
  return writingVoice.strength !== 'off' && writingVoice.samples.length > 0
}

/**
 * Runs a single fast voice-fidelity polish pass across all academic paper sections,
 * preserving exact section headings and paragraph structure with lossless fallback.
 */
async function polishPaperSectionsWithVoice(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  sections: DeliverableSectionSpec[]
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
}): Promise<DeliverableSectionSpec[]> {
  const { sections, writingVoice, signal } = params
  if (sections.length === 0 || signal.aborted || !isVoicePolishEligible(writingVoice)) {
    return sections
  }

  const serialized = sections
    .map((sec) => `## ${sec.heading}\n\n${sec.paragraphs.join('\n\n')}`)
    .join('\n\n')

  try {
    const polished = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: serialized,
      promptContext: `${params.promptContext}\nKeep every "## Heading" line verbatim and keep the exact same ${sections.length} sections.`,
      writingVoice,
      courseContextBlock: params.courseContextBlock,
      kind: 'paper',
      signal
    })

    if (!polished || polished === serialized) return sections

    const blocks = polished
      .split(/\n(?=##\s+)/)
      .map((b) => b.trim())
      .filter(Boolean)
    if (blocks.length !== sections.length) return sections

    const rebuilt: DeliverableSectionSpec[] = []
    for (let i = 0; i < sections.length; i++) {
      const lines = blocks[i].split(/\n+/)
      const bodyLines = lines[0]?.startsWith('## ') ? lines.slice(1) : lines
      const paragraphs = bodyLines
        .join('\n\n')
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
      if (paragraphs.length === 0) return sections
      rebuilt.push({ heading: sections[i].heading, paragraphs })
    }
    return rebuilt
  } catch {
    return sections
  }
}

function buildCourseMaterialsPromptBlock(
  courseContextBlock?: string,
  courseSources?: Array<{ title: string; sourceKind: string }>
): string {
  const trimmed = (courseContextBlock || '').trim()
  if (!trimmed) return ''
  const manifest =
    courseSources && courseSources.length > 0
      ? `Indexed Course Sources: ${courseSources
          .map((s) => `${s.title} (${s.sourceKind})`)
          .slice(0, 12)
          .join('; ')}\n`
      : ''
  return `<course_materials>\n${manifest}${trimmed.slice(0, 18_000)}\n</course_materials>`
}

function buildDefaultHumanSteps(detection: DeliverableDetectionResult): string[] {
  if (detection.kind === 'study-guide') {
    return [
      'Review the generated Study Guide & Formulas (.docx) and Quick-Review Cues (.md).',
      'Launch and complete the proctored/in-person exam personally (AutoFill Desk left the exam page untouched).'
    ]
  }
  if (detection.kind === 'video-script') {
    return [
      'Click "Load in Teleprompter" to rehearse your timed Teleprompter Script (.md).',
      'Record your video/audio response using the Talking-Points Sheet (.docx) as reference.',
      'Upload the final recording on the assignment submission page.'
    ]
  }
  return [
    'Review the generated files in your AutoFill Deliverables folder.',
    ...(detection.requiresRecording
      ? ['Record your presentation using the included Teleprompter Speaker Script.']
      : []),
    'Upload the final file on the assignment submission page.'
  ]
}

export async function generateDeliverableFromPage(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  course: string
  assignmentTitle: string
  detection: DeliverableDetectionResult
  snapshot: DomPageSnapshot
  writingVoice?: WritingVoiceProfile
  userContext?: string
  courseContextBlock?: string
  courseSources?: Array<{ title: string; sourceKind: string }>
  topicHint?: string
  signal: AbortSignal
  baseDir?: string
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<PortalDeliverableSummary> {
  const {
    apiKey,
    backupApiKey,
    model,
    course,
    assignmentTitle,
    detection,
    snapshot,
    writingVoice,
    userContext,
    courseContextBlock,
    courseSources,
    topicHint,
    signal,
    baseDir,
    onRateLimitWait
  } = params

  const voiceContextText = `${assignmentTitle}\n${topicHint || ''}\n${snapshot.documentText.slice(0, 3500)}`
  const voiceBlock = writingVoice ? buildWritingVoiceBlock(writingVoice, voiceContextText).block : ''
  const topicAngleBlock = topicHint?.trim()
    ? `<student_topic_angle>\n${topicHint.trim()}\n</student_topic_angle>`
    : ''
  const courseMaterialsBlock = buildCourseMaterialsPromptBlock(courseContextBlock, courseSources)

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
  const geminiCascade = ['gemini-3.5-flash', model, 'gemini-3.5-flash-lite'].filter(
    (m, i, arr): m is string => Boolean(m) && arr.indexOf(m) === i
  )

  const callDeliverableStage = async (
    systemInstruction: string,
    promptText: string,
    geminiSchema: Schema,
    maxOutputTokens = 14_000
  ): Promise<Record<string, unknown>> => {
    const MAX_WAITS = 3
    let rateLimitWaits = 0
    let overloadAttempts = 0
    while (true) {
      const activeGeminiModel = geminiCascade[Math.min(overloadAttempts, geminiCascade.length - 1)]
      try {
        const res = await generateStructuredJson({
          apiKey,
          backupApiKey,
          tier: 'deep',
          taskRole: 'deliverable',
          geminiModelOverride: isGeminiPrimary ? activeGeminiModel : undefined,
          systemInstruction,
          promptText,
          geminiSchema,
          thinkingLevel: 'MEDIUM',
          maxOutputTokens,
          signal
        })
        const { parsed } = parseSolverJsonWithRepair(res.text)
        return (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      } catch (error) {
        if (signal.aborted) throw error
        if (isRateLimitError(error) && rateLimitWaits < MAX_WAITS) {
          const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
          await waitWithCountdown(waitMs, signal, (sec) =>
            onRateLimitWait?.(sec, rateLimitWaits, MAX_WAITS)
          )
          if (signal.aborted) throw error
          continue
        }
        if (isTransientOverload(error) && overloadAttempts < geminiCascade.length) {
          overloadAttempts += 1
          await waitWithCountdown(1500 * overloadAttempts, signal)
          if (signal.aborted) throw error
          continue
        }
        throw error
      }
    }
  }

  const sharedContextBlocks = [
    `Course: ${course}`,
    `Assignment: ${assignmentTitle}`,
    `Deliverable Kind: ${detection.kind}${detection.requiresRecording ? ' (also requires student recording)' : ''}`,
    topicAngleBlock,
    userContext?.trim() ? `<student_notes>\n${userContext.trim()}\n</student_notes>` : '',
    courseMaterialsBlock,
    voiceBlock,
    `<assignment_page_rubric>\n${snapshot.documentText.slice(0, 14_000)}\n</assignment_page_rubric>`
  ]
    .filter(Boolean)
    .join('\n\n')

  const SLIDE_DESIGN_RULES = `SLIDE DESIGN & TELEPROMPTER STANDARDS:
- Produce 7-9 substantive content slides (do NOT include a cover slide or references slide — those are rendered automatically).
- Give every slide a crisp 2-4 word uppercase category "kicker" (e.g. "THEORETICAL FRAMEWORK", "EMPIRICAL EVIDENCE", "CASE COMPARISON", "POLICY IMPLICATIONS").
- Vary "layout" purposefully across the deck using: "bullets", "two-column", "callout", and "table" (use at least one "two-column", one "callout", and one "table" when comparing frameworks, cases, or metrics).
- Keep on-slide "bullets" concise and scannable (3-5 crisp bullets, max ~15-18 words each — NEVER walls of text on slides).
- For "two-column" slides: put core points in "bullets" and complementary evidence/implications/case details in "rightColumn" (3-4 crisp items).
- For "callout" slides: put a punchy 1-2 sentence thesis/framework statement in "callout" and supporting points in "bullets". Also add a concise "callout" key takeaway on key "bullets" or "table" slides when helpful.
- For "table" slides: provide a structured "tableRows" 2D array with 1 header row + 3-4 compact data rows (3-4 columns each, crisp cell text).
- Write rich, natural, conversational "speakerNotes" of ~110-150 spoken words per slide so a 7-9 slide deck yields a genuine ~6-9 minute presentation in Presenter View and Teleprompter.`

  let blueprint: DeliverableBlueprint

  // Fast deterministic path for MOCK_SOLVER=1 tests
  if (isMockSolverEnabled()) {
    const mockObj = await callDeliverableStage(
      'You are the Academic Deliverable Builder inside AutoFill Desk. Return a complete JSON deliverable blueprint.',
      `${sharedContextBlocks}\n\nGenerate the complete JSON blueprint now.`,
      DELIVERABLE_SCHEMA,
      12_000
    )
    const slides = Array.isArray(mockObj.slides)
      ? mockObj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const sections = Array.isArray(mockObj.sections)
      ? mockObj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    blueprint = {
      title:
        (typeof mockObj.title === 'string' && mockObj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof mockObj.subtitle === 'string' && mockObj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: Array.isArray(mockObj.citations)
        ? mockObj.citations.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
      humanStepsRemaining:
        Array.isArray(mockObj.humanStepsRemaining) && mockObj.humanStepsRemaining.length > 0
          ? mockObj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
    return writeDeliverableFiles(blueprint, course, baseDir)
  }

  // Phase 3 Multi-Stage Grounded Generation for Mixed / Project deliverables
  if (detection.kind === 'mixed' || detection.kind === 'project') {
    // Stage 1: Dedicated Presentation Deck + Timed Teleprompter Script
    const stage1System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 1 of 2: Publication-Grade Presentation Deck & Timed Teleprompter Script).',
      'Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) deeply.',
      SLIDE_DESIGN_RULES,
      '- Ground concepts, theories, and terminology directly in <course_materials> whenever provided, and honor <student_topic_angle> as the central thesis direction.',
      '- Match the natural voice inside <writing_voice> in spoken speakerNotes when provided.',
      '- Include credible academic/course citations and a 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage1Obj = await callDeliverableStage(
      stage1System,
      `${sharedContextBlocks}\n\nGenerate Stage 1 (7-9 visual slides + ~110-150 word speakerNotes per slide) as strict JSON now.`,
      PRESENTATION_STAGE_SCHEMA,
      14_000
    )

    const deckTitle =
      (typeof stage1Obj.title === 'string' && stage1Obj.title.trim()) ||
      assignmentTitle ||
      'Assignment Deliverable'
    const deckSubtitle =
      (typeof stage1Obj.subtitle === 'string' && stage1Obj.subtitle.trim()) || course
    const slides = Array.isArray(stage1Obj.slides)
      ? stage1Obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const stage1Citations = Array.isArray(stage1Obj.citations)
      ? stage1Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []
    const humanSteps =
      Array.isArray(stage1Obj.humanStepsRemaining) && stage1Obj.humanStepsRemaining.length > 0
        ? stage1Obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
        : buildDefaultHumanSteps(detection)

    // Stage 2: Dedicated Full-Depth Academic Paper aligned to Stage 1 deck
    const slideOutlineSummary = slides
      .map((s, idx) => `${idx + 1}. ${s.heading}: ${s.bullets.slice(0, 3).join(' | ')}`)
      .join('\n')

    const stage2System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 2 of 2: Full-Depth Academic Paper).',
      'Write a cohesive, publication-grade university paper aligned with the Stage 1 presentation outline, the assignment rubric, <student_topic_angle>, and <course_materials>.',
      'PAPER DEPTH STANDARDS:',
      '- Produce 5-7 thorough, logically progressing academic sections (e.g., Introduction & Central Thesis, Course/Theoretical Framework, Deep Empirical/Textual Analysis, Case/Comparative Synthesis, Counterarguments & Limitations, Conclusion & Implications).',
      '- Write 2-3 substantive, well-developed paragraphs per section (~90-150 words per paragraph) — complete analytical prose, NEVER thin bullet stubs.',
      '- Actively integrate specific theories, readings, concepts, and evidence from <course_materials> whenever provided, plus substantive counterarguments and concrete in-text citations.',
      '- Follow <writing_voice> stylometric targets cleanly (sentence burstiness, contraction rules, punctuation rules, banned-cliché list).',
      '- Return a full formatted "citations" array (APA/academic format).',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage2Prompt = [
      sharedContextBlocks,
      slideOutlineSummary
        ? `<stage1_presentation_outline>\nTitle: ${deckTitle}\nSubtitle: ${deckSubtitle}\n${slideOutlineSummary}\n</stage1_presentation_outline>`
        : '',
      'Generate Stage 2 (5-7 full-depth academic sections with 2-3 substantive paragraphs each + citations) as strict JSON now.'
    ]
      .filter(Boolean)
      .join('\n\n')

    const stage2Obj = await callDeliverableStage(
      stage2System,
      stage2Prompt,
      PAPER_STAGE_SCHEMA,
      16_000
    )

    let sections = Array.isArray(stage2Obj.sections)
      ? stage2Obj.sections
          .map(normalizeSectionSpec)
          .filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    const stage2Citations = Array.isArray(stage2Obj.citations)
      ? stage2Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []

    // Fast voice-fidelity second pass on paper prose when student has active writing voice
    if (sections.length > 0 && isVoicePolishEligible(writingVoice) && !signal.aborted) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${deckTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title: deckTitle,
      subtitle: deckSubtitle,
      kind: detection.kind,
      slides,
      sections,
      citations: mergeUniqueStrings([stage2Citations, stage1Citations]),
      humanStepsRemaining: humanSteps
    }
  } else {
    // Single-Artifact High-Depth Tailored Generation
    const kindInstructions: Record<Exclude<typeof detection.kind, 'mixed' | 'project'>, string> = {
      presentation: [
        'DELIVERABLE TARGET: Standalone Publication-Grade Presentation Deck & Timed Teleprompter Script.',
        SLIDE_DESIGN_RULES,
        '- You may leave "sections" as an empty array [] and invest full output depth into rich slides and ~110-150 word speakerNotes per slide.'
      ].join('\n'),
      paper: [
        'DELIVERABLE TARGET: Standalone Full-Depth Academic Paper / Essay / Report.',
        '- Produce 5-7 thorough, logically structured academic sections in "sections" with 2-3 substantive paragraphs per section (~90-150 words per paragraph).',
        '- Integrate specific frameworks, readings, and terminology from <course_materials> whenever provided, plus substantive counterarguments, concrete evidence, and formatted academic citations.',
        '- You may leave "slides" as an empty array [] and invest full output depth into rich academic prose.'
      ].join('\n'),
      'video-script': [
        'DELIVERABLE TARGET: Timed Spoken Video/Audio Teleprompter Script & Printable Talking-Points Sheet.',
        '- Produce 5-7 timed spoken segments in "slides" (e.g., heading "0:00–0:50 — Opening Hook & Thesis", category kicker, 2-3 crisp visual/delivery bullet cues, and ~110-150 natural spoken words in "speakerNotes" ready to read aloud on a teleprompter).',
        '- Produce 3-5 structured printable outline sections in "sections" (2-3 concrete paragraphs/cues per section covering delivery pacing, core evidence, and transitions).',
        '- Integrate <course_materials> and <student_topic_angle> naturally in conversational spoken language.'
      ].join('\n'),
      'study-guide': [
        'DELIVERABLE TARGET: Comprehensive Proctored-Exam Study Guide, Formula Reference & Quick-Review Flash Cards.',
        '- Produce 5-7 thorough exam-prep sections in "sections" (2-3 substantive paragraphs per section) covering core concepts, exact formulas, step-by-step worked examples, common exam traps/pitfalls, and a pre-exam readiness checklist.',
        '- Produce 5-7 crisp flash-review cards in "slides" (varied layouts including comparison "table" where helpful, concise key takeaways, and compact spoken/HUD review cues in "speakerNotes").',
        '- Ground formulas, definitions, and examples directly in <course_materials> whenever provided.',
        '- NEVER attempt to answer or submit a proctored exam.'
      ].join('\n')
    }

    const singleSystem = [
      'You are the Academic Deliverable Builder inside AutoFill Desk. Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) carefully and produce a thorough, publication-grade deliverable blueprint as strict JSON.',
      kindInstructions[detection.kind],
      '- Follow <writing_voice> stylometric targets cleanly whenever provided.',
      '- Include credible academic/course citations and a clear 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const obj = await callDeliverableStage(
      singleSystem,
      `${sharedContextBlocks}\n\nGenerate the complete, high-depth JSON blueprint now.`,
      DELIVERABLE_SCHEMA,
      14_000
    )

    const slides = Array.isArray(obj.slides)
      ? obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    let sections = Array.isArray(obj.sections)
      ? obj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []

    if (
      detection.kind === 'paper' &&
      sections.length > 0 &&
      isVoicePolishEligible(writingVoice) &&
      !signal.aborted
    ) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${assignmentTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title:
        (typeof obj.title === 'string' && obj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof obj.subtitle === 'string' && obj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: Array.isArray(obj.citations)
        ? obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
      humanStepsRemaining:
        Array.isArray(obj.humanStepsRemaining) && obj.humanStepsRemaining.length > 0
          ? obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
  }

  return writeDeliverableFiles(blueprint, course, baseDir)
}

