import { readFileSync } from 'fs'
import { extractTextFromBuffer } from '../documents/document-extractor'
import { markupPlainText, parseMarkup } from '../../format/markup'
import { chartSpecFromTableRows } from './visual-renderer'
import { cleanSlideHeadline } from './pptx-builder'
import type { DeliverableBlueprint } from './deliverable-engine'

/**
 * Output-integrity check: is the wrapper hurting what the model produced?
 *
 *  - Bucket A (context): the model was given less than the student's page / course material
 *    (prompt truncation, dropped sources). Reported by the caller as `contextFindings`.
 *  - Bucket D (output): the model wrote it, but it never reached the file the student gets —
 *    dropped by a layout, cut short by a renderer, or lost in normalization.
 *
 * Works on the files actually written to disk (read back with the same extractor used for course
 * documents), so it checks the outcome, not the renderer's intentions. Zero API calls.
 */

export type IntegrityBucket = 'A' | 'D'

export interface IntegrityFinding {
  bucket: IntegrityBucket
  /** Which file / slide / field, e.g. "Slide Deck · slide 3 · metric 2 detail". */
  where: string
  problem: 'dropped' | 'cut' | 'truncated-input' | 'not-written'
  /** First ~120 chars of the affected text (or a description for context findings). */
  sample: string
}

export interface IntegrityReport {
  checkedAt: number
  /** Number of model-written text items compared against the files. */
  checked: number
  findings: IntegrityFinding[]
}

interface ExpectedUnit {
  where: string
  text: string
}

interface WrittenFile {
  kind: string
  label: string
  path: string
}

/** Lowercase, accents stripped, quotes/dashes unified, thousands commas collapsed, non-alphanumeric → space. */
export function normalizeForIntegrity(text: string): string {
  return ` ${String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `
}

function unitsForDeck(bp: DeliverableBlueprint, label: string): ExpectedUnit[] {
  const units: ExpectedUnit[] = [{ where: `${label} · title`, text: bp.title }]
  if (bp.subtitle) units.push({ where: `${label} · subtitle`, text: bp.subtitle })
  bp.slides.forEach((s, i) => {
    const at = `${label} · slide ${i + 2} "${s.heading.slice(0, 40)}"`
    units.push({ where: `${at} · heading`, text: cleanSlideHeadline(s.heading) })
    // Cosmetic ALL-CAPS kickers are intentionally omitted by the editorial PPTX builder (G8 anti-slop).
    s.bullets.forEach((b, j) => units.push({ where: `${at} · bullet ${j + 1}`, text: b }))
    ;(s.rightColumn || []).forEach((b, j) => units.push({ where: `${at} · right column ${j + 1}`, text: b }))
    if (s.callout) units.push({ where: `${at} · callout`, text: s.callout })
    if (s.leftHeading) units.push({ where: `${at} · left heading`, text: s.leftHeading })
    if (s.rightHeading) units.push({ where: `${at} · right heading`, text: s.rightHeading })
    if (s.calloutHeading) units.push({ where: `${at} · callout heading`, text: s.calloutHeading })
    ;(s.metrics || []).forEach((m, j) => {
      units.push({ where: `${at} · metric ${j + 1} value`, text: m.value })
      units.push({ where: `${at} · metric ${j + 1} label`, text: m.label })
      if (m.detail) units.push({ where: `${at} · metric ${j + 1} detail`, text: m.detail })
    })
    ;(s.steps || []).forEach((st, j) => {
      units.push({ where: `${at} · step ${j + 1} title`, text: st.stepTitle })
      if (st.detail) units.push({ where: `${at} · step ${j + 1} detail`, text: st.detail })
    })
    if (s.tableRows && s.tableRows.length > 0) {
      const plottedChart =
        (s.layout === 'chart-split' || s.layout === 'table') ? chartSpecFromTableRows(s.tableRows) : null
      if (plottedChart) {
        plottedChart.categories.forEach((cat, idx) => {
          if (cat.trim()) units.push({ where: `${at} · chart category ${idx + 1}`, text: cat })
        })
        plottedChart.series.forEach((ser, sIdx) => {
          if (ser.name.trim()) units.push({ where: `${at} · chart series ${sIdx + 1}`, text: ser.name })
          ser.data.forEach((val, vIdx) => {
            units.push({ where: `${at} · chart series ${sIdx + 1} point ${vIdx + 1}`, text: String(val) })
          })
        })
      } else {
        s.tableRows.forEach((row, r) =>
          row.forEach((cell, c) => {
            if (cell.trim()) units.push({ where: `${at} · table row ${r + 1} col ${c + 1}`, text: cell })
          })
        )
      }
    }
    if (s.speakerNotes) {
      s.speakerNotes
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .forEach((p, j) => units.push({ where: `${at} · speaker notes ¶${j + 1}`, text: p }))
    }
  })
  bp.citations.forEach((c, i) => units.push({ where: `${label} · reference ${i + 1}`, text: c }))
  return units
}

function unitsForDocx(bp: DeliverableBlueprint, label: string): ExpectedUnit[] {
  const units: ExpectedUnit[] = [{ where: `${label} · title`, text: bp.title }]
  const sections =
    bp.sections.length > 0
      ? bp.sections
      : bp.slides.map((s) => ({
          heading: s.heading,
          paragraphs: [...s.bullets, ...(s.speakerNotes ? [s.speakerNotes] : [])]
        }))
  sections.forEach((sec, i) => {
    const at = `${label} · section ${i + 1} "${sec.heading.slice(0, 40)}"`
    units.push({ where: `${at} · heading`, text: sec.heading })
    sec.paragraphs.forEach((p, j) => units.push({ where: `${at} · paragraph ${j + 1}`, text: p }))
  })
  bp.citations.forEach((c, i) => units.push({ where: `${label} · reference ${i + 1}`, text: c }))
  return units
}

function unitsForScript(bp: DeliverableBlueprint, label: string): ExpectedUnit[] {
  const units: ExpectedUnit[] = []
  if (bp.slides.length > 0) {
    bp.slides.forEach((s, i) => {
      const at = `${label} · cue ${i + 1}`
      units.push({ where: `${at} · heading`, text: s.heading })
      units.push({ where: `${at} · spoken text`, text: s.speakerNotes || s.bullets.join(' ') })
    })
  } else {
    bp.sections.forEach((sec, i) => {
      units.push({ where: `${label} · cue ${i + 1} · heading`, text: sec.heading })
      sec.paragraphs.forEach((p, j) => units.push({ where: `${label} · cue ${i + 1} · paragraph ${j + 1}`, text: p }))
    })
  }
  bp.citations.forEach((c, i) => units.push({ where: `${label} · reference ${i + 1}`, text: c }))
  return units
}

/** The unit as a rendered file shows it: markup read, link addresses and list numbers not text. */
function visibleNorm(unitText: string, links: boolean): string {
  const blocks = parseMarkup(unitText)
  return blocks ? normalizeForIntegrity(markupPlainText(blocks, { numbers: false, links })) : normalizeForIntegrity(unitText)
}

/** Present in full → null; present only as a shortened prefix → 'cut'; absent → 'dropped'. */
function locateUnit(unitText: string, fileNorm: string): 'cut' | 'dropped' | null {
  const raw = normalizeForIntegrity(unitText)
  if (raw.trim().length === 0) return null
  if (fileNorm.includes(raw)) return null
  // A rendered file shows the writer's markup as formatting: a link's address and a list item's
  // number are no longer words of the text. Compare what the reader sees (format/markup.ts).
  const norm = visibleNorm(unitText, false)
  if (norm.trim().length === 0 || fileNorm.includes(norm)) return null
  // Where a link cannot be live (a slide) its address follows its text
  if (fileNorm.includes(visibleNorm(unitText, true))) return null
  const words = norm.trim().split(' ')
  if (words.length >= 4) {
    // A word-aligned prefix of at least a third of the text means it was shortened, not lost
    for (let n = words.length - 1; n >= Math.max(3, Math.ceil(words.length / 3)); n--) {
      if (fileNorm.includes(` ${words.slice(0, n).join(' ')} `)) return 'cut'
    }
  }
  return 'dropped'
}

/** Reads back every written deliverable file and compares it with what the model produced. */
export function auditDeliverableFiles(
  bp: DeliverableBlueprint,
  files: WrittenFile[],
  contextFindings: IntegrityFinding[] = []
): IntegrityReport {
  const findings: IntegrityFinding[] = [...contextFindings]
  let checked = 0
  for (const file of files) {
    let fileText = ''
    try {
      fileText = extractTextFromBuffer(readFileSync(file.path), file.path)
    } catch {
      fileText = ''
    }
    if (!fileText.trim()) {
      findings.push({ bucket: 'D', where: file.label, problem: 'not-written', sample: 'file is empty or unreadable' })
      continue
    }
    const fileNorm = normalizeForIntegrity(fileText)
    const units =
      file.kind === 'pptx'
        ? unitsForDeck(bp, file.label)
        : file.kind === 'docx'
          ? unitsForDocx(bp, file.label)
          : unitsForScript(bp, file.label)
    for (const unit of units) {
      checked++
      const problem = locateUnit(unit.text, fileNorm)
      if (problem) {
        findings.push({ bucket: 'D', where: unit.where, problem, sample: unit.text.replace(/\s+/g, ' ').slice(0, 120) })
      }
    }
  }
  return { checkedAt: Date.now(), checked, findings }
}

/** One-line summary for the run log, e.g. "D: 2 cut, 1 dropped · A: page cut to 14,000 chars". */
export function summarizeIntegrityReport(report: IntegrityReport): string {
  if (report.findings.length === 0) return `all ${report.checked} model-written items reached the files intact`
  const count = (bucket: IntegrityBucket, problem: IntegrityFinding['problem']): number =>
    report.findings.filter((f) => f.bucket === bucket && f.problem === problem).length
  const parts: string[] = []
  const dCut = count('D', 'cut')
  const dDropped = count('D', 'dropped')
  const dMissing = count('D', 'not-written')
  if (dCut || dDropped || dMissing) {
    parts.push(
      `D (output): ${[dCut && `${dCut} cut short`, dDropped && `${dDropped} dropped`, dMissing && `${dMissing} file(s) unreadable`]
        .filter(Boolean)
        .join(', ')} of ${report.checked} items`
    )
  }
  const aFindings = report.findings.filter((f) => f.bucket === 'A')
  if (aFindings.length > 0) parts.push(`A (context): ${aFindings.map((f) => f.sample).join('; ')}`)
  return parts.join(' · ')
}
