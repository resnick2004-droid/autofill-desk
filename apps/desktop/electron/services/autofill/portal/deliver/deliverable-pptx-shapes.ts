import { parseInlineMarkup, runsPlainText } from '../../format/markup'
import { pptxRunsXml } from '../../format/markup-office'
import { DeliverableMetricCard, DeliverableProcessStep, DeliverableSlideLayout } from './deliverable-types'

export function xmlEsc(s: string): string {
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
export interface RenderedSlideSpec {
  title: string
  kicker?: string
  bullets: string[]
  speakerNotes: string
  layout: DeliverableSlideLayout
  callout?: string
  rightColumn?: string[]
  tableRows?: string[][]
  leftHeading?: string
  rightHeading?: string
  calloutHeading?: string
  metrics?: DeliverableMetricCard[]
  steps?: DeliverableProcessStep[]
  isCover?: boolean
  isReferences?: boolean
}

export function buildThemeXml(): string {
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

export function buildRectShapeXml(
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

export function buildTextBoxXml(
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

export function buildPlainParaXml(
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
  // The writer's inline markup becomes run formatting on top of the paragraph's own style
  const runs = pptxRunsXml(parseInlineMarkup(text), { sz: opts.sz, colorHex: opts.colorHex, font, bold: opts.bold, italic: opts.italic })
  return `<a:p>${pPr}${runs}</a:p>`
}

/** The visible text of one line of the writer's text (inline markup read, not shown). */
export function visibleText(text: string): string {
  return runsPlainText(parseInlineMarkup(String(text || '')), { links: true })
}

/** A list marker the writer put before a bullet ("- ", "* ", "• "); never the first sign of "**bold**". */
export const LEADING_BULLET_MARK = /^(?:[•▪▸]\s*|[-–—*]\s+)/

export function buildBulletListXml(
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
  const clean = items.map((b) => String(b || '').replace(LEADING_BULLET_MARK, '').trim()).filter(Boolean)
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
        pptxRunsXml(parseInlineMarkup(item), { sz: opts.sz, colorHex: opts.colorHex, font: 'Calibri' }) +
        `</a:p>`
      )
    })
    .join('')
}

export function pickBulletFontSize(items: string[], compact = false): number {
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

// ── Text fitting: shrink to fit the box instead of chopping the model's words ──────────────────

export const EMU_PER_PT = 12700

export interface TextFitOptions {
  bold?: boolean
  /** ALL-CAPS text renders ~20% wider. */
  caps?: boolean
  /** Line spacing in 1/1000 % (OOXML spcPct), e.g. 118000 = 118%. */
  linePct?: number
  /** Space before each paragraph after the first, in points. */
  spcBefPts?: number
  /** Left indent eaten by bullet markers, in EMU. */
  indentEmu?: number
}

export function wrappedLineCount(text: string, perLine: number): number {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0) return 1
  let lines = 1
  let cur = 0
  for (const w of words) {
    let len = w.length
    if (cur > 0 && cur + 1 + len <= perLine) {
      cur += 1 + len
      continue
    }
    if (cur > 0) lines++
    while (len > perLine) {
      lines++
      len -= perLine
    }
    cur = len
  }
  return lines
}

/**
 * Estimated height (pt) of paragraphs wrapped in a box. Calibri averages ~0.5em per character;
 * the factors below are deliberately a little wide so estimates err toward fitting.
 */
export function estimateTextHeightPt(paragraphs: string[], boxCx: number, sz: number, opts: TextFitOptions): number {
  const pt = sz / 100
  const charW = pt * (opts.caps ? 0.64 : opts.bold ? 0.55 : 0.51)
  const usableW = Math.max(1, (boxCx - (opts.indentEmu ?? 0)) / EMU_PER_PT)
  const perLine = Math.max(4, Math.floor(usableW / charW))
  const lineH = pt * 1.2 * ((opts.linePct ?? 100000) / 100000)
  const lines = paragraphs.reduce((n, p) => n + wrappedLineCount(p, perLine), 0)
  return lines * lineH + Math.max(0, paragraphs.length - 1) * (opts.spcBefPts ?? 0)
}

/** Largest font size (hundredths of a pt, stepping down from baseSz to minSz) that fits the box. */
export function fitFontSizeToBox(
  paragraphs: string[],
  boxCx: number,
  boxCy: number,
  baseSz: number,
  minSz: number,
  opts: TextFitOptions = {}
): number {
  const boxH = boxCy / EMU_PER_PT
  for (let sz = baseSz; sz > minSz; sz -= 50) {
    if (estimateTextHeightPt(paragraphs, boxCx, sz, opts) <= boxH) return sz
  }
  return minSz
}

/**
 * Fits one piece of model text into a fixed box: shrink the font first; only if it still can't
 * fit at minSz, end at a word boundary with "…" (never mid-word, never mid-citation silently —
 * the output-integrity check reports any such cut).
 */
export function fitTextToBox(
  text: string,
  boxCx: number,
  boxCy: number,
  baseSz: number,
  minSz: number,
  opts: TextFitOptions = {}
): { text: string; sz: number; cut: boolean } {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  // Measured as the reader sees it; markup is kept when the text fits and dropped when it must be cut
  const visible = visibleText(clean)
  const sz = fitFontSizeToBox([visible], boxCx, boxCy, baseSz, minSz, opts)
  const boxH = boxCy / EMU_PER_PT
  if (estimateTextHeightPt([visible], boxCx, sz, opts) <= boxH) return { text: clean, sz, cut: false }
  const words = visible.split(' ')
  let lo = 1
  let hi = words.length - 1
  let best = 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (estimateTextHeightPt([`${words.slice(0, mid).join(' ')}…`], boxCx, minSz, opts) <= boxH) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return { text: `${words.slice(0, best).join(' ').replace(/[\s,;:(–—-]+$/, '')}…`, sz: minSz, cut: true }
}

/** Shortens a single-line label (file names, footers) at a word boundary, never mid-word. */
export function shortenAtWordBoundary(text: string, maxChars: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  const visible = visibleText(clean)
  if (visible.length <= maxChars) return clean
  const cut = visible.slice(0, maxChars - 1)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > maxChars * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:(–—-]+$/, '')}…`
}

/** Bullet-list font size: the usual density-based size, reduced further if the list would overflow its box. */
export function fitBulletFontSize(items: string[], boxCx: number, boxCy: number, compact: boolean, spcBef: number): number {
  const clean = items.map((b) => visibleText(String(b || '').trim())).filter(Boolean)
  const preferred = pickBulletFontSize(clean, compact)
  return fitFontSizeToBox(clean.map((b) => `▸  ${b}`), boxCx, boxCy, preferred, 1000, {
    linePct: 122000,
    spcBefPts: spcBef / 100,
    indentEmu: 240000
  })
}

export function buildTableGraphicFrameXml(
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

export function buildCalloutBannerXml(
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
  const preferredSz = isNavy ? (text.length > 170 ? 1650 : 1850) : text.length > 170 ? 1300 : 1450
  // The label line takes ~15pt of the box; the body gets the rest and shrinks to fit it.
  const bodySz = fitFontSizeToBox([text], cx - 310000, cy - 140000 - 190500, preferredSz, isNavy ? 1200 : 1000, {
    bold: isNavy,
    linePct: 118000
  })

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
      buildPlainParaXml(shortenAtWordBoundary(label.toUpperCase(), 90), {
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

/**
 * KPI / Big-Stat Highlight layout: 2-3 elevated white stat cards across the top half
 * (each with a #0284C7 top accent strip, huge bold value, bold label, muted source caption),
 * then a full-width analytical-takeaways card tying the numbers back to the thesis.
 */
export function buildMetricsLayoutXml(
  nextId: () => number,
  metrics: DeliverableMetricCard[],
  takeaways: string[],
  leadText = ''
): string {
  const cards = metrics.slice(0, 3)
  const n = Math.max(1, cards.length)
  const zoneX = 685800
  const zoneW = 10820400
  const gap = 260000
  const cardW = Math.round((zoneW - gap * (n - 1)) / n)
  const rowY = 1560000
  const cardH = 1980000
  const shapes: string[] = []

  cards.forEach((card, idx) => {
    const x = zoneX + idx * (cardW + gap)
    const textW = cardW - 240000
    const value = fitTextToBox(String(card.value || ''), textW, 820000, 3400, 2000, { bold: true })
    const label = fitTextToBox(String(card.label || ''), textW, 360000, 1300, 1000, { bold: true, linePct: 108000 })
    const detail = card.detail?.trim() ? fitTextToBox(card.detail, textW, 420000, 1050, 800, { linePct: 106000 }) : null
    shapes.push(
      buildRectShapeXml(nextId(), `KPI Card ${idx + 1}`, x, rowY, cardW, cardH, 'FFFFFF', {
        borderHex: 'CBD5E1',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), `KPI Accent ${idx + 1}`, x, rowY, cardW, 66000, '0284C7'))
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `KPI Value ${idx + 1}`,
        x + 120000,
        rowY + 300000,
        cardW - 240000,
        820000,
        buildPlainParaXml(value.text, {
          sz: value.sz,
          colorHex: '0F172A',
          bold: true,
          algn: 'ctr'
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `KPI Label ${idx + 1}`,
        x + 120000,
        rowY + 1130000,
        cardW - 240000,
        360000,
        buildPlainParaXml(label.text, {
          sz: label.sz,
          colorHex: '1E293B',
          bold: true,
          algn: 'ctr',
          linePct: 108000
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (detail) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          `KPI Detail ${idx + 1}`,
          x + 120000,
          rowY + 1500000,
          cardW - 240000,
          420000,
          buildPlainParaXml(detail.text, {
            sz: detail.sz,
            colorHex: '64748B',
            algn: 'ctr',
            linePct: 106000
          }),
          { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
  })

  // Full-width analytical takeaways card tying the data back to the thesis
  const takeawayY = 3760000
  const takeawayH = 2360000
  shapes.push(
    buildRectShapeXml(nextId(), 'Takeaways Card', zoneX, takeawayY, zoneW, takeawayH, 'F1F5F9', {
      borderHex: 'E2E8F0',
      borderW: 12700,
      round: true
    })
  )
  shapes.push(buildRectShapeXml(nextId(), 'Takeaways Accent', zoneX, takeawayY, 95000, takeawayH, '1E293B'))
  const takeawayItems = takeaways.map((t) => t.trim()).filter(Boolean)
  const lead = leadText.trim()
  // A callout on a metrics slide leads the takeaways card ("Heading: callout") — it used to be
  // silently dropped (caught live by the output-integrity check, 2026-12-10).
  const bodyCx = zoneW - 560000
  const bodyCy = takeawayH - 460000
  const takeawaySz = lead
    ? fitFontSizeToBox([lead, ...takeawayItems.map((b) => `▸  ${b}`)], bodyCx, bodyCy, 1300, 950, {
        linePct: 112000,
        spcBefPts: 6,
        indentEmu: 240000
      })
    : fitBulletFontSize(takeawayItems, bodyCx, bodyCy, true, 1100)
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Takeaways Body',
      zoneX + 300000,
      takeawayY + 230000,
      bodyCx,
      bodyCy,
      (lead ? buildPlainParaXml(lead, { sz: takeawaySz, colorHex: '0F172A', bold: true, linePct: 112000 }) : '') +
        (takeawayItems.length > 0 || !lead
          ? buildBulletListXml(takeawayItems.length > 0 ? takeawayItems : [''], {
              sz: takeawaySz,
              colorHex: '1E293B',
              markerHex: '0284C7',
              spcBef: lead ? 600 : 1100
            })
          : ''),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
  return shapes.join('')
}

/**
 * Numbered horizontal step/flow layout: 3-4 step cards side-by-side with bold number badges,
 * sky top stripes, chevron connectors between cards, and an optional synthesis strip at the bottom.
 */
/**
 * A light strip holding a slide's lead sentence (callout) and its bullet points, fitted to the box.
 * Layouts whose main area is a table or step cards use it so the model's bullets are never dropped.
 */
/** A points strip's bold lead line: "Heading: callout" so neither is lost. */
