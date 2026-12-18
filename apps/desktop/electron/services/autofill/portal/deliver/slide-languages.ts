/**
 * Non-Template Multi-Language Presentation Engine (`portal/deliver/slide-languages.ts`).
 *
 * Calibrated to peer-reviewed academic & executive presentation standards:
 *   - Michael Alley's Assertion-Evidence Framework (Penn State / Nature / IEEE):
 *     declarative action-title headlines (30–36pt), high-impact visual evidence occupying 60–70%
 *     of the stage, and scannable body/annotation text (>= 17–20pt primary, >= 14–16pt chart/table).
 *   - Presentation Zen / Slide:ology / McKinsey stage-balance rules:
 *     content-hugging vertical centering (zero giant half-empty boxes), disciplined 3-color
 *     hierarchy, generous breathing room, and bold typographic authority without AI icon-card slop.
 *
 * Visual Languages:
 *   1. `swiss-editorial`   — Magazine / Economist / Apple Keynote editorial craft (0 icons, 0 Bento cards).
 *   2. `consulting-brief`  — McKinsey / Bain / HBS action-title & exhibit standard (0 icons, sharp exhibits).
 *   3. `whiteboard-sketch` — Authentic `Rough.js` hand-drawn notebook/Excalidraw sketches with content-hugging frames.
 *   4. `photo-editorial`   — High-contrast dark/light lookbook driven by full-bleed photography & big type.
 *   5. `modern-studio`     — Handled by `pptx-builder.ts`.
 */
import type PptxGenJS from 'pptxgenjs'
import { notesPlainText, parseInlineMarkup, runsPlainText } from '../../format/markup'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'
import type { DeckTheme } from './pptx-themes'
import {
  renderRoughArrowPng,
  renderRoughBarPng,
  renderRoughBoxPng,
  renderRoughCirclePng,
  renderRoughUnderlinePng
} from './rough-renderer'
import {
  chartSpecFromTableRows,
  type AcademicChartSpec,
  type WikimediaFigure
} from './visual-renderer'
import type { VisualLanguageId } from '../writing/student-angle'

function cleanText(raw: string): string {
  return runsPlainText(parseInlineMarkup(String(raw || '')), { links: true }).trim()
}

function cleanHeadline(raw: string): string {
  const cleaned = cleanText(raw)
  const colonIdx = cleaned.indexOf(':')
  if (colonIdx > 2 && colonIdx < 36) {
    const left = cleaned.slice(0, colonIdx).trim()
    const right = cleaned.slice(colonIdx + 1).trim()
    const rightWords = right.split(/\s+/).filter(Boolean).length
    if (rightWords >= 4 && !/^\$?\d/.test(left)) return right
  }
  return cleaned
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '0'
  if (Math.abs(v) >= 1000 && Math.abs(v - Math.round(v)) < 1e-6) {
    return Math.round(v).toLocaleString('en-US')
  }
  if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v))
  return String(Number(v.toFixed(2)))
}

/**
 * Estimates wrapped text height in inches so boxes hug their real content cleanly
 * instead of leaving 60% dead empty space inside fixed tall rectangles.
 */
function estimateWrappedHeightIn(text: string, widthIn: number, fontSizePt: number, lineMult = 1.28): number {
  const clean = cleanText(text)
  if (!clean) return 0
  // Average character width ≈ 0.54 × em in inches (1 pt = 1/72 in)
  const charsPerLine = Math.max(10, Math.floor((widthIn * 72) / (fontSizePt * 0.54)))
  const paragraphs = clean.split(/\n+/)
  let lines = 0
  for (const p of paragraphs) {
    lines += Math.max(1, Math.ceil(p.length / charsPerLine))
  }
  return (lines * fontSizePt * lineMult) / 72
}

function toRuns(
  raw: string,
  color: string,
  fontSize: number,
  fontFace: string
): PptxGenJS.TextProps[] {
  const parsed = parseInlineMarkup(String(raw || ''))
  if (parsed.length === 0) return [{ text: '', options: { color, fontSize, fontFace } }]
  return parsed.map((r) => ({
    text: r.br ? '\n' : r.text,
    options: {
      color,
      fontSize,
      fontFace: r.code ? 'Courier New' : fontFace,
      bold: Boolean(r.bold),
      italic: Boolean(r.italic),
      strike: Boolean(r.strike)
    }
  }))
}

/**
 * Renders classroom-legible open typographic lists (`17pt–20pt` floor per Assertion-Evidence &
 * Presentation Zen standards), vertically centered cleanly when appropriate.
 */
function addOpenTypographicList(
  slide: PptxGenJS.Slide,
  items: string[],
  box: { x: number; y: number; w: number; h: number },
  opts: {
    fontFace: string
    textColor: string
    accentColor: string
    fontSize?: number
    marker?: string
    spaceAfter?: number
    valign?: 'top' | 'middle'
  }
): void {
  const clean = items.map((s) => cleanText(s)).filter(Boolean)
  if (clean.length === 0) return
  const totalChars = clean.reduce((a, b) => a + b.length, 0)
  // Academic readability floor: 17–20pt primary body (scales down gently only for very dense slides)
  const autoSize =
    clean.length <= 2 && totalChars < 170
      ? 20
      : clean.length <= 3 && totalChars < 240
        ? 18.5
        : clean.length <= 4 && totalChars < 340
          ? 17
          : 15.5
  const fs = opts.fontSize ?? autoSize
  const rows: PptxGenJS.TextProps[] = []
  clean.forEach((line, idx) => {
    if (opts.marker) {
      rows.push({
        text: `${opts.marker}  `,
        options: { color: opts.accentColor, fontSize: fs, bold: true, fontFace: opts.fontFace }
      })
    }
    const runs = toRuns(line, opts.textColor, fs, opts.fontFace)
    runs.forEach((r, ri) => {
      rows.push({
        text: r.text,
        options: {
          ...r.options,
          breakLine: ri === runs.length - 1 && idx < clean.length - 1,
          paraSpaceAfter: opts.spaceAfter ?? (clean.length >= 4 ? 12 : 16)
        }
      })
    })
  })
  slide.addText(rows, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    valign: opts.valign ?? 'top',
    lineSpacingMultiple: 1.28,
    fit: 'shrink'
  })
}

/**
 * Anti-Monotony Rhythm Composer:
 * Ensures adjacent slides never share the exact same structural geometry or visual weight.
 */
export function assignSlideRhythms(slides: DeliverableSlideSpec[]): number[] {
  const variants: number[] = []
  for (let i = 0; i < slides.length; i++) {
    const prevLayout = i > 0 ? slides[i - 1].layout : ''
    const prevVar = i > 0 ? variants[i - 1] : -1
    if (slides[i].layout === prevLayout) {
      variants.push((prevVar + 1) % 3)
    } else {
      variants.push(i % 2)
    }
  }
  return variants
}

function dedupeCoverSubtitle(bp: DeliverableBlueprint, courseName: string): {
  eyebrow: string
  subtitle: string
  meta: string
} {
  const rawSub = bp.subtitle ? cleanText(bp.subtitle) : ''
  const rawCourse = cleanText(courseName)
  const same = Boolean(rawSub && rawCourse && rawSub.toLowerCase() === rawCourse.toLowerCase())
  return {
    eyebrow: (rawCourse || 'PRESENTATION').toUpperCase(),
    subtitle: same ? (bp.slides[0]?.heading ? cleanHeadline(bp.slides[0].heading) : '') : rawSub,
    meta: rawCourse || rawSub
  }
}

/**
 * Lecture-hall legible Keynote-safe vector chart (`14–16pt` category/value labels, `12pt` ticks).
 */
function renderEditorialVectorChart(
  slide: PptxGenJS.Slide,
  spec: AcademicChartSpec,
  box: { x: number; y: number; w: number; h: number },
  opts: {
    fontFace: string
    textColor: string
    mutedColor: string
    ruleColor: string
    primaryBar: string
    secondaryBar: string
    rounded?: boolean
    roughMode?: boolean
  }
): void {
  const categories = spec.categories.slice(0, 6)
  const series = spec.series.slice(0, 3)
  if (categories.length === 0 || series.length === 0) return

  const allVals = series.flatMap((s) => s.data.slice(0, categories.length)).filter((v) => Number.isFinite(v))
  const rawMax = Math.max(1, ...allVals)
  const mag = Math.pow(10, Math.floor(Math.log10(rawMax)))
  const step = rawMax / mag <= 2 ? mag / 2 : rawMax / mag <= 4 ? mag : rawMax / mag <= 8 ? mag * 2 : mag * 2.5
  const axisMax = Math.ceil((rawMax * 1.18) / step) * step
  const ticks = 4

  const isRange =
    !opts.roughMode &&
    series.length === 2 &&
    categories.every((_, i) => (series[1].data[i] ?? 0) >= (series[0].data[i] ?? 0) && (series[0].data[i] ?? 0) > 0)

  if (isRange) {
    slide.addText(`${cleanText(series[0].name)}  →  ${cleanText(series[1].name)}`, {
      x: box.x,
      y: box.y,
      w: box.w,
      h: 0.36,
      fontSize: 14,
      bold: true,
      color: opts.mutedColor,
      fontFace: opts.fontFace
    })
  } else {
    const cols = [opts.primaryBar, opts.secondaryBar, '64748B']
    const itemW = Math.min(3.35, (box.w - 0.1) / Math.max(1, series.length))
    series.forEach((ser, si) => {
      const lx = box.x + si * itemW
      slide.addShape('rect', {
        x: lx,
        y: box.y + 0.09,
        w: 0.24,
        h: 0.16,
        fill: { color: cols[si % cols.length] },
        line: { type: 'none' }
      })
      slide.addText(cleanText(ser.name), {
        x: lx + 0.32,
        y: box.y,
        w: Math.max(1.2, itemW - 0.42),
        h: 0.34,
        fontSize: 12.5,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle',
        fit: 'shrink'
      })
    })
  }

  const labelW = Math.min(2.35, box.w * 0.32)
  const plotX = box.x + labelW + 0.18
  const plotW = box.w - labelW - 1.15
  const plotY = box.y + 0.56
  const plotH = box.h - 1.1

  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks
    const tx = plotX + plotW * frac
    slide.addShape('rect', {
      x: tx,
      y: plotY,
      w: t === 0 ? 0.022 : 0.012,
      h: plotH,
      fill: { color: t === 0 ? opts.textColor : opts.ruleColor },
      line: { type: 'none' }
    })
    slide.addText(fmtNum(axisMax * frac), {
      x: tx - 0.52,
      y: plotY + plotH + 0.1,
      w: 1.04,
      h: 0.3,
      fontSize: 12,
      color: opts.mutedColor,
      fontFace: opts.fontFace,
      align: 'center'
    })
  }
  if (opts.roughMode) {
    slide.addImage({
      data: renderRoughUnderlinePng({ widthPx: 520, heightPx: 22, strokeHex: opts.textColor, seed: 21 }),
      x: plotX - 0.06,
      y: plotY + plotH - 0.07,
      w: plotW + 0.12,
      h: 0.18
    })
  }

  const groupH = plotH / categories.length

  if (isRange) {
    let peakIdx = 0
    let peakV = -Infinity
    categories.forEach((_, i) => {
      if ((series[1].data[i] ?? 0) > peakV) {
        peakV = series[1].data[i] ?? 0
        peakIdx = i
      }
    })
    categories.forEach((cat, ci) => {
      const lo = Math.max(0, series[0].data[ci] ?? 0)
      const hi = Math.max(lo, series[1].data[ci] ?? 0)
      const gy = plotY + ci * groupH
      const barH = opts.rounded ? Math.min(0.48, groupH * 0.42) : Math.min(0.38, groupH * 0.34)
      const by = gy + (groupH - barH) / 2
      const x0 = plotX + (lo / axisMax) * plotW
      const x1 = plotX + (hi / axisMax) * plotW
      const bw = Math.max(0.34, x1 - x0)

      slide.addText(cleanText(cat), {
        x: box.x,
        y: gy,
        w: labelW,
        h: groupH,
        fontSize: 15,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle',
        fit: 'shrink'
      })
      slide.addShape(opts.rounded ? 'roundRect' : 'rect', {
        x: x0,
        y: by,
        w: bw,
        h: barH,
        ...(opts.rounded ? { rectRadius: 0.5 } : {}),
        fill: { color: ci === peakIdx ? opts.primaryBar : opts.secondaryBar },
        line: { type: 'none' }
      })
      slide.addText(fmtNum(lo), {
        x: Math.max(plotX - 0.12, x0 - 1.0),
        y: by - 0.02,
        w: 0.9,
        h: barH + 0.04,
        fontSize: 13.5,
        color: opts.mutedColor,
        fontFace: opts.fontFace,
        align: 'right',
        valign: 'middle'
      })
      slide.addText(fmtNum(hi), {
        x: x0 + bw + 0.1,
        y: by - 0.02,
        w: 1.0,
        h: barH + 0.04,
        fontSize: 14.5,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle'
      })
    })
    return
  }

  const innerPad = Math.min(0.18, groupH * 0.14)
  const barGap = 0.08
  const barH = Math.min(0.42, Math.max(0.2, (groupH - innerPad * 2 - barGap * (series.length - 1)) / series.length))
  const cols = [opts.primaryBar, opts.secondaryBar, '64748B']

  categories.forEach((cat, ci) => {
    const gy = plotY + ci * groupH
    slide.addText(cleanText(cat), {
      x: box.x,
      y: gy,
      w: labelW,
      h: groupH,
      fontSize: 15,
      bold: true,
      color: opts.textColor,
      fontFace: opts.fontFace,
      valign: 'middle',
      fit: 'shrink'
    })
    series.forEach((ser, si) => {
      const val = Math.max(0, ser.data[ci] ?? 0)
      const bw = Math.max(0.28, (val / axisMax) * plotW)
      const by = gy + innerPad + si * (barH + barGap)
      const col = cols[si % cols.length]
      if (opts.roughMode) {
        slide.addImage({
          data: renderRoughBarPng({
            widthPx: Math.max(64, Math.round(bw * 96)),
            heightPx: Math.max(30, Math.round(barH * 96)),
            strokeHex: opts.textColor,
            fillHex: col,
            seed: ci * 11 + si * 7 + 3
          }),
          x: plotX,
          y: by,
          w: bw,
          h: barH
        })
      } else {
        slide.addShape('rect', {
          x: plotX,
          y: by,
          w: bw,
          h: barH,
          fill: { color: col },
          line: { type: 'none' }
        })
      }
      slide.addText(fmtNum(val), {
        x: plotX + bw + 0.1,
        y: by - 0.02,
        w: 1.0,
        h: barH + 0.04,
        fontSize: 13.5,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle'
      })
    })
  })
}

/** Generous, classroom-legible publication table (`15–16.5pt` text, ample row breathing room). */
function renderCleanPublicationTable(
  slide: PptxGenJS.Slide,
  headers: string[],
  bodyRows: string[][],
  box: { x: number; y: number; w: number; colW?: number[] },
  opts: {
    fontFace: string
    headerBg: string
    headerText: string
    textColor: string
    stripeBg: string
    highlightRowIdx?: number
    highlightBg?: string
    borderColor: string
    fontSize?: number
  }
): void {
  const fs = opts.fontSize ?? (bodyRows.length <= 4 ? 16 : 14)
  const padV = bodyRows.length <= 4 ? 13 : 9
  const tableData: PptxGenJS.TableRow[] = [
    headers.map((h) => ({
      text: cleanText(h),
      options: {
        fill: { color: opts.headerBg },
        color: opts.headerText,
        bold: true,
        fontSize: fs,
        fontFace: opts.fontFace,
        margin: [padV, 14, padV, 14] as [number, number, number, number]
      }
    })),
    ...bodyRows.map((row, rIdx) => {
      const isHi = opts.highlightRowIdx === rIdx
      return row.map((cell, cIdx) => ({
        text: cleanText(cell),
        options: {
          fill: { color: isHi ? opts.highlightBg || opts.stripeBg : rIdx % 2 === 1 ? opts.stripeBg : 'FFFFFF' },
          color: opts.textColor,
          bold: cIdx === 0 || isHi,
          fontSize: fs,
          fontFace: opts.fontFace,
          margin: [padV, 14, padV, 14] as [number, number, number, number]
        }
      }))
    })
  ]
  slide.addTable(tableData, {
    x: box.x,
    y: box.y,
    w: box.w,
    ...(box.colW ? { colW: box.colW } : {}),
    border: { type: 'solid', pt: 0.75, color: opts.borderColor },
    autoPage: false
  })
}

// ===========================================================================
// 1. SWISS EDITORIAL — HIGH-POLISH MAGAZINE / ECONOMIST / KEYNOTE TYPOGRAPHY
//    Zero rounded cards, zero icon circles, bold asymmetric color-blocking &
//    commanding 18–20pt body / 34–38pt headlines / 64pt hero numbers
// ===========================================================================

function renderSwissCover(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme,
  coverPhoto: WikimediaFigure | null
): void {
  const slide = pptx.addSlide()
  const { eyebrow, subtitle, meta } = dedupeCoverSubtitle(bp, courseName)
  const ink = '111827'
  const muted = '4B5563'
  const accent = theme.accent
  slide.background = { color: 'FAF9F6' }

  if (coverPhoto?.dataUri) {
    slide.addImage({ data: coverPhoto.dataUri, x: 7.2, y: 0, w: 6.13, h: 7.5, sizing: { type: 'cover', w: 6.13, h: 7.5 } })
    slide.addShape('rect', { x: 7.2, y: 7.06, w: 6.13, h: 0.44, fill: { color: '000000', transparency: 45 }, line: { type: 'none' } })
    slide.addText(coverPhoto.attribution, { x: 7.4, y: 7.12, w: 5.73, h: 0.3, fontSize: 10, color: 'F3F4F6', fontFace: 'Helvetica Neue', align: 'right' })
  } else {
    // High-polish editorial color-blocked right pillar (dramatic architectural contrast, zero cartoon badges!)
    slide.addShape('rect', { x: 9.85, y: 0, w: 3.48, h: 7.5, fill: { color: theme.darkPanelBg }, line: { type: 'none' } })
    slide.addShape('rect', { x: 9.85, y: 0, w: 0.1, h: 7.5, fill: { color: accent }, line: { type: 'none' } })
    slide.addText(String(bp.slides.length).padStart(2, '0'), {
      x: 10.2,
      y: 4.9,
      w: 2.8,
      h: 1.5,
      fontSize: 78,
      color: theme.highlight,
      fontFace: 'Georgia',
      align: 'right'
    })
    slide.addText('SECTIONS', {
      x: 10.2,
      y: 6.32,
      w: 2.8,
      h: 0.34,
      fontSize: 11,
      bold: true,
      charSpacing: 2.4,
      color: theme.darkPanelMuted,
      fontFace: 'Helvetica Neue',
      align: 'right'
    })
  }

  const contentW = coverPhoto?.dataUri ? 6.1 : 8.55
  slide.addShape('rect', { x: 0.8, y: 0.85, w: 1.5, h: 0.07, fill: { color: accent }, line: { type: 'none' } })
  slide.addText(eyebrow, {
    x: 0.8,
    y: 1.12,
    w: contentW,
    h: 0.34,
    fontSize: 12,
    bold: true,
    charSpacing: 2.4,
    color: accent,
    fontFace: 'Helvetica Neue'
  })
  slide.addText(cleanText(bp.title), {
    x: 0.8,
    y: 1.78,
    w: contentW,
    h: 2.75,
    fontSize: 52,
    color: ink,
    fontFace: 'Georgia',
    valign: 'top',
    fit: 'shrink'
  })
  slide.addShape('rect', { x: 0.8, y: 4.88, w: contentW, h: 0.02, fill: { color: 'D1D5DB' }, line: { type: 'none' } })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 0.8,
      y: 5.14,
      w: contentW,
      h: 0.95,
      fontSize: 20,
      color: muted,
      fontFace: 'Helvetica Neue',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: 0.8,
      y: 6.32,
      w: contentW,
      h: 0.36,
      fontSize: 13,
      bold: true,
      color: ink,
      fontFace: 'Helvetica Neue'
    })
  }
}

function renderSwissSlide(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  rhythmVariant: number,
  photo: WikimediaFigure | null
): void {
  if (s.speakerNotes) slide.addNotes(notesPlainText(s.speakerNotes))
  const ink = '111827'
  const muted = '52525B'
  const rule = 'D4D4D8'
  const accent = theme.accent
  const headFont = 'Georgia'
  const bodyFont = 'Helvetica Neue'

  // Dramatic full-canvas dark statement slide (zero boxes, commanding editorial scale!)
  if (s.layout === 'statement') {
    slide.background = { color: theme.darkPanelBg }
    if (s.sectionLabel) {
      slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
        x: 0.85,
        y: 0.56,
        w: 11.6,
        h: 0.32,
        fontSize: 11.5,
        bold: true,
        charSpacing: 2.2,
        color: theme.highlight,
        fontFace: bodyFont
      })
    }
    slide.addText(cleanHeadline(s.heading), {
      x: 0.85,
      y: 0.98,
      w: 11.6,
      h: 0.65,
      fontSize: 24,
      color: theme.darkPanelMuted,
      fontFace: bodyFont,
      fit: 'shrink'
    })
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addText(s.callout ? `“${cleanText(quote)}”` : cleanText(quote), {
      x: 0.85,
      y: 1.8,
      w: 11.6,
      h: 2.65,
      fontSize: 36,
      italic: true,
      color: 'FFFFFF',
      fontFace: headFont,
      valign: 'middle',
      lineSpacingMultiple: 1.22,
      fit: 'shrink'
    })
    slide.addShape('rect', { x: 0.85, y: 4.72, w: 11.6, h: 0.02, fill: { color: theme.highlight }, line: { type: 'none' } })
    if (rest.length > 0) {
      const colW = (11.6 - 0.4 * (rest.length - 1)) / rest.length
      rest.forEach((pt, idx) => {
        slide.addText(toRuns(pt, theme.darkPanelText, 16.5, bodyFont), {
          x: 0.85 + idx * (colW + 0.4),
          y: 5.02,
          w: colW,
          h: 1.65,
          valign: 'top',
          lineSpacingMultiple: 1.28,
          fit: 'shrink'
        })
      })
    }
    slide.addText(String(slideNum), {
      x: 11.55,
      y: 7.0,
      w: 1.0,
      h: 0.28,
      fontSize: 11,
      bold: true,
      color: theme.darkPanelMuted,
      fontFace: bodyFont,
      align: 'right'
    })
    return
  }

  // Full-bleed asymmetric photo editorial slide (18pt legible type + zero boxes)
  if (photo?.dataUri) {
    slide.background = { color: 'FAF9F6' }
    const rightPhoto = rhythmVariant % 2 === 0
    const px = rightPhoto ? 6.85 : 0
    const pw = 6.48
    const tx = rightPhoto ? 0.72 : 7.12
    const tw = 5.55
    slide.addImage({ data: photo.dataUri, x: px, y: 0, w: pw, h: 7.5, sizing: { type: 'cover', w: pw, h: 7.5 } })
    slide.addShape('rect', { x: px, y: 7.06, w: pw, h: 0.44, fill: { color: '000000', transparency: 45 }, line: { type: 'none' } })
    slide.addText(photo.attribution, { x: px + 0.2, y: 7.12, w: pw - 0.4, h: 0.3, fontSize: 10, color: 'F3F4F6', fontFace: bodyFont, align: rightPhoto ? 'right' : 'left' })

    if (s.sectionLabel) {
      slide.addText(cleanText(s.sectionLabel).toUpperCase(), { x: tx, y: 0.56, w: tw, h: 0.3, fontSize: 11, bold: true, charSpacing: 2.0, color: accent, fontFace: bodyFont })
    }
    slide.addText(cleanHeadline(s.heading), {
      x: tx,
      y: 0.94,
      w: tw,
      h: 1.25,
      fontSize: 32,
      color: ink,
      fontFace: headFont,
      valign: 'top',
      fit: 'shrink'
    })
    slide.addShape('rect', { x: tx, y: 2.34, w: 1.35, h: 0.05, fill: { color: accent }, line: { type: 'none' } })
    const allPts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, allPts, { x: tx, y: 2.65, w: tw, h: s.callout ? 3.1 : 4.15 }, {
      fontFace: bodyFont,
      textColor: ink,
      accentColor: accent,
      fontSize: 17.5,
      marker: '—',
      spaceAfter: 16
    })
    if (s.callout) {
      slide.addShape('rect', { x: tx, y: 5.85, w: tw, h: 0.02, fill: { color: rule }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: tx, y: 6.0, w: tw, h: 0.8, fontSize: 15, italic: true, color: muted, fontFace: headFont, fit: 'shrink' })
    }
    slide.addText(String(slideNum), { x: tx, y: 7.0, w: tw, h: 0.28, fontSize: 11, bold: true, color: muted, fontFace: bodyFont, align: rightPhoto ? 'left' : 'right' })
    return
  }

  // Standard Swiss Editorial open canvas
  slide.background = { color: 'FAF9F6' }
  if (s.sectionLabel) {
    slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
      x: 0.72,
      y: 0.36,
      w: 11.8,
      h: 0.28,
      fontSize: 11,
      bold: true,
      charSpacing: 2.2,
      color: accent,
      fontFace: bodyFont
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.72,
    y: s.sectionLabel ? 0.68 : 0.42,
    w: 11.88,
    h: 0.84,
    fontSize: 34,
    color: ink,
    fontFace: headFont,
    valign: 'middle',
    fit: 'shrink'
  })
  const topY = s.sectionLabel ? 1.74 : 1.5
  slide.addShape('rect', { x: 0.72, y: topY - 0.14, w: 11.88, h: 0.018, fill: { color: rule }, line: { type: 'none' } })

  // Legible subtle footer (11pt)
  slide.addText(`${cleanText(bp.title)}${courseName ? `  ·  ${cleanText(courseName)}` : ''}`, {
    x: 0.72,
    y: 7.02,
    w: 9.8,
    h: 0.28,
    fontSize: 10.5,
    color: muted,
    fontFace: bodyFont
  })
  slide.addText(String(slideNum), {
    x: 11.55,
    y: 7.02,
    w: 1.05,
    h: 0.28,
    fontSize: 11,
    bold: true,
    color: ink,
    fontFace: bodyFont,
    align: 'right'
  })

  // Metrics: Giant 64pt bare numerals + balanced 17pt implications filling the full stage cleanly
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const metrics = s.metrics.slice(0, 4)
    const colW = 11.88 / metrics.length
    const statH = s.bullets.length > 0 ? 2.65 : 4.6
    metrics.forEach((m, idx) => {
      const x = 0.72 + idx * colW
      if (idx > 0) {
        slide.addShape('rect', { x, y: topY + 0.14, w: 0.015, h: statH - 0.24, fill: { color: rule }, line: { type: 'none' } })
      }
      const padL = idx > 0 ? 0.34 : 0
      slide.addText(cleanText(m.value), {
        x: x + padL,
        y: topY + 0.1,
        w: colW - padL - 0.2,
        h: 1.25,
        fontSize: cleanText(m.value).length > 8 ? 40 : 62,
        color: idx === 0 ? accent : ink,
        fontFace: headFont,
        valign: 'bottom',
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + padL,
        y: topY + 1.42,
        w: colW - padL - 0.2,
        h: 0.62,
        fontSize: 16,
        bold: true,
        color: ink,
        fontFace: bodyFont,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + padL,
          y: topY + 2.08,
          w: colW - padL - 0.2,
          h: 0.44,
          fontSize: 12,
          color: muted,
          fontFace: bodyFont,
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      const lowY = topY + statH + 0.18
      slide.addShape('rect', { x: 0.72, y: lowY, w: 11.88, h: 0.015, fill: { color: rule }, line: { type: 'none' } })
      const mid = Math.ceil(s.bullets.length / 2)
      addOpenTypographicList(slide, s.bullets.slice(0, mid), { x: 0.72, y: lowY + 0.26, w: 5.65, h: 2.15 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 16.5, marker: '—', spaceAfter: 12 })
      addOpenTypographicList(slide, s.bullets.slice(mid), { x: 6.72, y: lowY + 0.26, w: 5.88, h: 2.15 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 16.5, marker: '—', spaceAfter: 12 })
    }
    return
  }

  // Chart-Split: Open high-legibility chart + crisp right takeaways (16.5pt)
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.72, y: topY + 0.14, w: hasB ? 7.35 : 11.88, h: 4.8 }, {
        fontFace: bodyFont,
        textColor: ink,
        mutedColor: muted,
        ruleColor: rule,
        primaryBar: accent,
        secondaryBar: theme.secondary,
        rounded: false
      })
      if (hasB) {
        slide.addShape('rect', { x: 8.32, y: topY + 0.16, w: 0.018, h: 4.7, fill: { color: rule }, line: { type: 'none' } })
        slide.addText((s.rightHeading || 'Key findings').toUpperCase(), {
          x: 8.62,
          y: topY + 0.14,
          w: 4.0,
          h: 0.34,
          fontSize: 11.5,
          bold: true,
          charSpacing: 1.8,
          color: accent,
          fontFace: bodyFont
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.62, y: topY + 0.58, w: 4.0, h: 4.35 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 16, marker: '—', spaceAfter: 14 })
      }
      if (s.callout) {
        slide.addText(cleanText(s.callout), { x: 0.72, y: 6.48, w: 11.88, h: 0.4, fontSize: 13.5, italic: true, color: muted, fontFace: headFont })
      }
      return
    }
    renderCleanPublicationTable(slide, s.tableRows[0], s.tableRows.slice(1), { x: 0.72, y: topY + 0.24, w: 11.88 }, {
      fontFace: bodyFont,
      headerBg: ink,
      headerText: 'FFFFFF',
      textColor: ink,
      stripeBg: 'F4F4F5',
      borderColor: rule,
      fontSize: 16
    })
    return
  }

  // Comparison: Generous 16.5pt publication matrix filling the stage cleanly + bold dark callout strip
  if (s.layout === 'comparison' && s.steps && s.steps.length >= 2) {
    const activeIdx = s.steps.findIndex((c) => /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${c.stepTitle} ${c.detail || ''}`))
    renderCleanPublicationTable(
      slide,
      ['Framework / Option', 'Key Characteristics & Fit'],
      s.steps.map((st) => [st.stepTitle, st.detail || '']),
      { x: 0.72, y: topY + 0.16, w: 11.88, colW: [3.6, 8.28] },
      {
        fontFace: bodyFont,
        headerBg: ink,
        headerText: 'FFFFFF',
        textColor: ink,
        stripeBg: 'F3F4F6',
        highlightRowIdx: activeIdx >= 0 ? activeIdx : 1,
        highlightBg: theme.accentSoft,
        borderColor: rule,
        fontSize: 16.5
      }
    )
    if (s.callout) {
      slide.addShape('rect', { x: 0.72, y: 5.42, w: 11.88, h: 1.12, fill: { color: theme.darkPanelBg }, line: { type: 'none' } })
      slide.addShape('rect', { x: 0.72, y: 5.42, w: 0.1, h: 1.12, fill: { color: theme.highlight }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 1.04, y: 5.5, w: 11.3, h: 0.96, fontSize: 17, italic: true, color: 'FFFFFF', fontFace: headFont, valign: 'middle', fit: 'shrink' })
    }
    if (s.bullets.length > 0 && !s.callout) {
      addOpenTypographicList(slide, s.bullets, { x: 0.72, y: 5.25, w: 11.88, h: 1.5 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 15.5, marker: '—' })
    }
    return
  }

  // Timeline / Diagram / Roadmap: Open architectural rail centered vertically with commanding 17pt type!
  if (s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 5)
    const gap = 0.32
    const colW = (11.88 - gap * (steps.length - 1)) / steps.length
    const isTimeline = s.layout === 'timeline'
    const railY = topY + 1.05

    slide.addShape('rect', { x: 0.72, y: railY, w: 11.88, h: 0.025, fill: { color: rule }, line: { type: 'none' } })
    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (colW + gap)
      const isEnd = idx === steps.length - 1
      slide.addShape('rect', {
        x,
        y: railY - 0.055,
        w: 0.56,
        h: 0.12,
        fill: { color: isEnd ? accent : ink },
        line: { type: 'none' }
      })
      slide.addText(isTimeline ? cleanText(st.stepTitle) : `0${idx + 1}`, {
        x,
        y: topY + 0.24,
        w: colW,
        h: 0.62,
        fontSize: isTimeline ? 20 : 34,
        bold: isTimeline,
        color: isEnd ? accent : ink,
        fontFace: headFont,
        fit: 'shrink'
      })
      if (!isTimeline) {
        slide.addText(cleanText(st.stepTitle), {
          x,
          y: railY + 0.34,
          w: colW,
          h: 0.7,
          fontSize: 19,
          bold: true,
          color: ink,
          fontFace: bodyFont,
          valign: 'top',
          fit: 'shrink'
        })
      }
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x,
          y: isTimeline ? railY + 0.42 : railY + 1.12,
          w: colW,
          h: 3.1,
          fontSize: steps.length >= 5 ? 14.5 : 16.5,
          color: muted,
          fontFace: bodyFont,
          valign: 'top',
          lineSpacingMultiple: 1.3,
          fit: 'shrink'
        })
      }
    })
    if (s.callout) {
      slide.addShape('rect', { x: 0.72, y: 5.62, w: 11.88, h: 0.96, fill: { color: theme.darkPanelBg }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 1.0, y: 5.68, w: 11.3, h: 0.84, fontSize: 16, italic: true, color: 'FFFFFF', fontFace: headFont, valign: 'middle', fit: 'shrink' })
    }
    if (s.bullets.length > 0 && !s.callout) {
      addOpenTypographicList(slide, s.bullets, { x: 0.72, y: 5.5, w: 11.88, h: 1.25 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 15, marker: '—' })
    }
    return
  }

  // Two-Column: High-contrast Asymmetric Editorial Split (crisp open left + rich color-blocked right panel OR hairline magazine)
  if (s.layout === 'two-column' || (s.rightColumn && s.rightColumn.length > 0)) {
    const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))
    const colH = s.callout ? 4.0 : 4.82

    // Left clean open column
    slide.addShape('rect', { x: 0.72, y: topY + 0.14, w: 1.2, h: 0.05, fill: { color: theme.secondary }, line: { type: 'none' } })
    slide.addText(cleanText(s.leftHeading || 'Primary perspective').toUpperCase(), {
      x: 0.72,
      y: topY + 0.3,
      w: 5.5,
      h: 0.38,
      fontSize: 13,
      bold: true,
      charSpacing: 1.8,
      color: theme.secondary,
      fontFace: bodyFont
    })
    addOpenTypographicList(slide, left, { x: 0.72, y: topY + 0.84, w: 5.55, h: colH - 0.84 }, { fontFace: bodyFont, textColor: ink, accentColor: theme.secondary, fontSize: 18, marker: '—', spaceAfter: 18 })

    // Right subtle tinted/dark architectural column (sharp edges, zero rounded AI slop!)
    slide.addShape('rect', { x: 6.66, y: topY + 0.1, w: 5.94, h: colH, fill: { color: rhythmVariant % 2 === 0 ? theme.darkPanelBg : 'F1EFEA' }, line: { type: 'none' } })
    const darkRight = rhythmVariant % 2 === 0
    slide.addShape('rect', { x: 7.06, y: topY + 0.38, w: 1.2, h: 0.05, fill: { color: darkRight ? theme.highlight : accent }, line: { type: 'none' } })
    slide.addText(cleanText(s.rightHeading || 'Counterweight').toUpperCase(), {
      x: 7.06,
      y: topY + 0.54,
      w: 5.14,
      h: 0.38,
      fontSize: 13,
      bold: true,
      charSpacing: 1.8,
      color: darkRight ? theme.highlight : accent,
      fontFace: bodyFont
    })
    addOpenTypographicList(slide, right, { x: 7.06, y: topY + 1.06, w: 5.14, h: colH - 1.2 }, {
      fontFace: bodyFont,
      textColor: darkRight ? theme.darkPanelText : ink,
      accentColor: darkRight ? theme.highlight : accent,
      fontSize: 18,
      marker: '—',
      spaceAfter: 18
    })

    if (s.callout) {
      slide.addText(cleanText(s.callout), { x: 0.72, y: 6.14, w: 11.88, h: 0.62, fontSize: 16, italic: true, color: muted, fontFace: headFont })
    }
    return
  }

  // Bullets: Bold Asymmetric Editorial 40/60 Split (dramatic color-blocked focal left + crisp 18.5pt right!)
  const items = s.bullets.length > 0 ? s.bullets : [s.heading]
  if (items.length >= 2) {
    const focalText = s.callout || items[0]
    const rest = s.callout ? items : items.slice(1)
    slide.addShape('rect', { x: 0.72, y: topY + 0.14, w: 4.55, h: 4.78, fill: { color: theme.darkPanelBg }, line: { type: 'none' } })
    slide.addShape('rect', { x: 0.72, y: topY + 0.14, w: 4.55, h: 0.08, fill: { color: theme.highlight }, line: { type: 'none' } })
    slide.addText(cleanText(focalText), {
      x: 1.06,
      y: topY + 0.48,
      w: 3.88,
      h: 4.1,
      fontSize: 24,
      italic: Boolean(s.callout),
      color: 'FFFFFF',
      fontFace: headFont,
      valign: 'middle',
      lineSpacingMultiple: 1.28,
      fit: 'shrink'
    })
    const rowH = Math.min(1.48, 4.75 / Math.max(1, rest.length))
    rest.forEach((pt, idx) => {
      const y = topY + 0.18 + idx * rowH
      if (idx > 0) {
        slide.addShape('rect', { x: 5.75, y: y - 0.14, w: 6.85, h: 0.015, fill: { color: rule }, line: { type: 'none' } })
      }
      slide.addText(toRuns(pt, ink, 18.5, bodyFont), {
        x: 5.75,
        y,
        w: 6.85,
        h: rowH - 0.2,
        valign: 'middle',
        lineSpacingMultiple: 1.26,
        fit: 'shrink'
      })
    })
  } else {
    addOpenTypographicList(slide, items, { x: 0.72, y: topY + 0.4, w: 11.88, h: 4.2 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 22, marker: '—', valign: 'middle' })
  }
}

// ===========================================================================
// 2. CONSULTING BRIEF — McKINSEY / BAIN / HBS EXECUTIVE STRATEGY STANDARD
//    Commanding 28pt action-title, 17–18pt structured commentary, full-stage exhibits
// ===========================================================================

function renderConsultingCover(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme
): void {
  const slide = pptx.addSlide()
  const { eyebrow, subtitle, meta } = dedupeCoverSubtitle(bp, courseName)
  const navy = theme.darkPanelBg
  const accent = theme.accent
  slide.background = { color: 'FFFFFF' }

  slide.addShape('rect', { x: 0, y: 0, w: 0.5, h: 7.5, fill: { color: navy }, line: { type: 'none' } })
  slide.addShape('rect', { x: 0.5, y: 0, w: 0.1, h: 7.5, fill: { color: accent }, line: { type: 'none' } })

  slide.addText(eyebrow, {
    x: 1.15,
    y: 1.5,
    w: 10.8,
    h: 0.34,
    fontSize: 12.5,
    bold: true,
    charSpacing: 2.0,
    color: accent,
    fontFace: 'Helvetica Neue'
  })
  slide.addText(cleanText(bp.title), {
    x: 1.15,
    y: 2.02,
    w: 11.2,
    h: 2.1,
    fontSize: 48,
    bold: true,
    color: navy,
    fontFace: 'Helvetica Neue',
    fit: 'shrink'
  })
  slide.addShape('rect', { x: 1.15, y: 4.32, w: 11.2, h: 0.03, fill: { color: navy }, line: { type: 'none' } })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 1.15,
      y: 4.62,
      w: 10.5,
      h: 0.95,
      fontSize: 21,
      color: '475569',
      fontFace: 'Helvetica Neue',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: 1.15,
      y: 6.32,
      w: 11.0,
      h: 0.36,
      fontSize: 13,
      bold: true,
      color: '64748B',
      fontFace: 'Helvetica Neue'
    })
  }
}

function renderConsultingSlide(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  photo: WikimediaFigure | null
): void {
  if (s.speakerNotes) slide.addNotes(notesPlainText(s.speakerNotes))
  const navy = theme.darkPanelBg
  const accent = theme.accent
  const text = '1E293B'
  const muted = '64748B'
  const rule = 'CBD5E1'
  const font = 'Helvetica Neue'

  slide.background = { color: 'FFFFFF' }

  if (s.sectionLabel) {
    slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
      x: 0.65,
      y: 0.28,
      w: 11.0,
      h: 0.26,
      fontSize: 10.5,
      bold: true,
      charSpacing: 1.6,
      color: accent,
      fontFace: font
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.65,
    y: s.sectionLabel ? 0.56 : 0.34,
    w: 12.0,
    h: 0.78,
    fontSize: 28,
    bold: true,
    color: navy,
    fontFace: font,
    valign: 'middle',
    fit: 'shrink'
  })
  const topY = 1.56
  slide.addShape('rect', { x: 0.65, y: 1.4, w: 12.02, h: 0.03, fill: { color: navy }, line: { type: 'none' } })

  slide.addShape('rect', { x: 0.65, y: 6.94, w: 12.02, h: 0.012, fill: { color: rule }, line: { type: 'none' } })
  slide.addText(`${cleanText(bp.title)}${courseName ? `  |  ${cleanText(courseName)}` : ''}`, {
    x: 0.65,
    y: 7.02,
    w: 10.2,
    h: 0.28,
    fontSize: 10,
    color: muted,
    fontFace: font
  })
  slide.addText(String(slideNum), {
    x: 11.65,
    y: 7.02,
    w: 1.0,
    h: 0.28,
    fontSize: 11,
    bold: true,
    color: navy,
    fontFace: font,
    align: 'right'
  })

  if (photo?.dataUri) {
    slide.addImage({ data: photo.dataUri, x: 7.05, y: topY + 0.08, w: 5.62, h: 4.85, sizing: { type: 'cover', w: 5.62, h: 4.85 } })
    slide.addText(photo.attribution, { x: 7.05, y: 6.54, w: 5.62, h: 0.28, fontSize: 10, color: muted, fontFace: font, align: 'right' })
    const pts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, pts, { x: 0.65, y: topY + 0.14, w: 6.05, h: s.callout ? 3.7 : 4.9 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 17, marker: '▪', spaceAfter: 16 })
    if (s.callout) {
      slide.addShape('rect', { x: 0.65, y: 5.45, w: 6.05, h: 1.08, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
      slide.addShape('rect', { x: 0.65, y: 5.45, w: 0.08, h: 1.08, fill: { color: accent }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.9, y: 5.52, w: 5.65, h: 0.94, fontSize: 15, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
    }
    return
  }

  // Metrics: Balanced KPI banner top + 2-column 17pt implications filling the ENTIRE lower stage!
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const ms = s.metrics.slice(0, 4)
    const cw = 12.02 / ms.length
    slide.addShape('rect', { x: 0.65, y: topY + 0.06, w: 12.02, h: 2.38, fill: { color: 'F4F7FA' }, line: { type: 'none' } })
    ms.forEach((m, idx) => {
      const x = 0.65 + idx * cw
      if (idx > 0) {
        slide.addShape('rect', { x, y: topY + 0.28, w: 0.018, h: 1.92, fill: { color: rule }, line: { type: 'none' } })
      }
      slide.addText(cleanText(m.value), {
        x: x + 0.28,
        y: topY + 0.18,
        w: cw - 0.5,
        h: 1.0,
        fontSize: cleanText(m.value).length > 8 ? 34 : 50,
        bold: true,
        color: idx === 0 ? accent : navy,
        fontFace: font,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.28,
        y: topY + 1.24,
        w: cw - 0.5,
        h: 0.56,
        fontSize: 15,
        bold: true,
        color: text,
        fontFace: font,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.28,
          y: topY + 1.84,
          w: cw - 0.5,
          h: 0.44,
          fontSize: 11.5,
          color: muted,
          fontFace: font,
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      slide.addText('KEY IMPLICATIONS', { x: 0.65, y: topY + 2.7, w: 8, h: 0.3, fontSize: 11.5, bold: true, charSpacing: 1.6, color: navy, fontFace: font })
      const mid = Math.ceil(s.bullets.length / 2)
      addOpenTypographicList(slide, s.bullets.slice(0, mid), { x: 0.65, y: topY + 3.12, w: 5.75, h: 2.1 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 16.5, marker: '▪', spaceAfter: 14 })
      addOpenTypographicList(slide, s.bullets.slice(mid), { x: 6.85, y: topY + 3.12, w: 5.82, h: 2.1 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 16.5, marker: '▪', spaceAfter: 14 })
    }
    return
  }

  // Chart-Split: Crisp 15pt-labeled consulting bar chart + 16pt structured takeaways
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.65, y: topY + 0.14, w: hasB ? 7.4 : 12.02, h: 4.85 }, {
        fontFace: font,
        textColor: text,
        mutedColor: muted,
        ruleColor: rule,
        primaryBar: navy,
        secondaryBar: accent,
        rounded: false
      })
      if (hasB) {
        slide.addShape('rect', { x: 8.32, y: topY + 0.14, w: 0.018, h: 4.85, fill: { color: rule }, line: { type: 'none' } })
        slide.addText((s.rightHeading || 'EXECUTIVE TAKEAWAYS').toUpperCase(), {
          x: 8.6,
          y: topY + 0.14,
          w: 4.08,
          h: 0.34,
          fontSize: 11.5,
          bold: true,
          charSpacing: 1.5,
          color: navy,
          fontFace: font
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.6, y: topY + 0.58, w: 4.08, h: 4.4 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 15.5, marker: '▪', spaceAfter: 14 })
      }
      return
    }
    renderCleanPublicationTable(slide, s.tableRows[0], s.tableRows.slice(1), { x: 0.65, y: topY + 0.22, w: 12.02 }, {
      fontFace: font,
      headerBg: navy,
      headerText: 'FFFFFF',
      textColor: text,
      stripeBg: 'F8FAFC',
      borderColor: rule,
      fontSize: 16
    })
    return
  }

  // Comparison / Roadmap / Timeline / Diagram: Full-stage 16.5pt tables OR content-hugging sharp exhibit blocks
  if (s.steps && s.steps.length >= 2) {
    if (s.layout === 'comparison' || s.layout === 'roadmap') {
      const activeIdx = s.layout === 'comparison'
        ? s.steps.findIndex((c) => /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${c.stepTitle} ${c.detail || ''}`))
        : -1
      renderCleanPublicationTable(
        slide,
        s.layout === 'roadmap' ? ['Section', 'Scope & Core Questions'] : ['Model / Option', 'Structural Characteristics'],
        s.steps.map((st) => [st.stepTitle, st.detail || '']),
        { x: 0.65, y: topY + 0.18, w: 12.02, colW: [3.6, 8.42] },
        {
          fontFace: font,
          headerBg: navy,
          headerText: 'FFFFFF',
          textColor: text,
          stripeBg: 'F8FAFC',
          highlightRowIdx: activeIdx >= 0 ? activeIdx : undefined,
          highlightBg: theme.accentSoft,
          borderColor: rule,
          fontSize: 16.5
        }
      )
      if (s.callout) {
        slide.addShape('rect', { x: 0.65, y: 5.48, w: 12.02, h: 1.06, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
        slide.addShape('rect', { x: 0.65, y: 5.48, w: 0.1, h: 1.06, fill: { color: accent }, line: { type: 'none' } })
        slide.addText(cleanText(s.callout), { x: 0.96, y: 5.54, w: 11.5, h: 0.94, fontSize: 16, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
      }
      if (s.bullets.length > 0 && !s.callout) {
        addOpenTypographicList(slide, s.bullets, { x: 0.65, y: 5.3, w: 12.02, h: 1.4 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 15.5, marker: '▪' })
      }
      return
    }

    // Content-hugging horizontal exhibit blocks vertically centered cleanly on the 16:9 stage!
    const steps = s.steps.slice(0, 5)
    const gap = 0.26
    const cw = (12.02 - gap * (steps.length - 1)) / steps.length
    const bodyFs = steps.length >= 5 ? 14.5 : 16.5
    const maxNeededH = Math.max(
      ...steps.map((st) => 1.35 + estimateWrappedHeightIn(st.detail || '', cw - 0.44, bodyFs, 1.3))
    )
    const availH = s.callout ? 3.85 : 4.85
    const boxH = Math.min(availH, Math.max(2.65, maxNeededH + 0.55))
    const startY = topY + (availH - boxH) / 2

    steps.forEach((st, idx) => {
      const x = 0.65 + idx * (cw + gap)
      const isEnd = idx === steps.length - 1
      slide.addShape('rect', { x, y: startY, w: cw, h: 0.09, fill: { color: isEnd ? accent : navy }, line: { type: 'none' } })
      slide.addShape('rect', { x, y: startY + 0.09, w: cw, h: boxH - 0.09, fill: { color: 'F4F7FA' }, line: { type: 'none' } })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.22,
        y: startY + 0.28,
        w: cw - 0.44,
        h: 0.66,
        fontSize: 17.5,
        bold: true,
        color: isEnd ? accent : navy,
        fontFace: font,
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.22,
          y: startY + 1.04,
          w: cw - 0.44,
          h: boxH - 1.24,
          fontSize: bodyFs,
          color: text,
          fontFace: font,
          lineSpacingMultiple: 1.28,
          fit: 'shrink'
        })
      }
    })
    if (s.callout) {
      slide.addShape('rect', { x: 0.65, y: 5.74, w: 12.02, h: 0.94, fill: { color: navy }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.92, y: 5.8, w: 11.48, h: 0.82, fontSize: 16, bold: true, color: 'FFFFFF', fontFace: font, valign: 'middle', fit: 'shrink' })
    }
    return
  }

  // Statement / Verdict: Bold sharp executive summary banner + generous 17pt supporting columns
  if (s.layout === 'statement') {
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addShape('rect', { x: 0.65, y: topY + 0.14, w: 12.02, h: 2.35, fill: { color: navy }, line: { type: 'none' } })
    slide.addShape('rect', { x: 0.65, y: topY + 0.14, w: 0.14, h: 2.35, fill: { color: theme.highlight }, line: { type: 'none' } })
    slide.addText(cleanText(quote), {
      x: 1.1,
      y: topY + 0.28,
      w: 11.2,
      h: 2.05,
      fontSize: 25,
      bold: true,
      color: 'FFFFFF',
      fontFace: font,
      valign: 'middle',
      fit: 'shrink'
    })
    if (rest.length > 0) {
      const cw = (12.02 - 0.36 * (rest.length - 1)) / rest.length
      rest.forEach((pt, idx) => {
        const x = 0.65 + idx * (cw + 0.36)
        slide.addShape('rect', { x, y: topY + 2.86, w: cw, h: 0.06, fill: { color: accent }, line: { type: 'none' } })
        slide.addText(toRuns(pt, text, 17, font), { x, y: topY + 3.1, w: cw, h: 2.0, valign: 'top', lineSpacingMultiple: 1.28, fit: 'shrink' })
      })
    }
    return
  }

  // Two-Column / Bullets: Crisp sharp consulting columns with 18pt body text!
  const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
  const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))
  const colH = s.callout ? 3.8 : 4.75

  slide.addShape('rect', { x: 0.65, y: topY + 0.14, w: 5.76, h: 0.5, fill: { color: navy }, line: { type: 'none' } })
  slide.addText(cleanText(s.leftHeading || 'Core findings').toUpperCase(), {
    x: 0.88,
    y: topY + 0.14,
    w: 5.3,
    h: 0.5,
    fontSize: 12.5,
    bold: true,
    charSpacing: 1.4,
    color: 'FFFFFF',
    fontFace: font,
    valign: 'middle'
  })
  addOpenTypographicList(slide, left, { x: 0.65, y: topY + 0.88, w: 5.76, h: colH - 0.74 }, { fontFace: font, textColor: text, accentColor: navy, fontSize: 17.5, marker: '▪', spaceAfter: 16 })

  slide.addShape('rect', { x: 6.91, y: topY + 0.14, w: 5.76, h: 0.5, fill: { color: accent }, line: { type: 'none' } })
  slide.addText(cleanText(s.rightHeading || 'Strategic implications').toUpperCase(), {
    x: 7.14,
    y: topY + 0.14,
    w: 5.3,
    h: 0.5,
    fontSize: 12.5,
    bold: true,
    charSpacing: 1.4,
    color: 'FFFFFF',
    fontFace: font,
    valign: 'middle'
  })
  addOpenTypographicList(slide, right, { x: 6.91, y: topY + 0.88, w: 5.76, h: colH - 0.74 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 17.5, marker: '▪', spaceAfter: 16 })

  if (s.callout) {
    slide.addShape('rect', { x: 0.65, y: 5.72, w: 12.02, h: 0.94, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
    slide.addShape('rect', { x: 0.65, y: 5.72, w: 0.1, h: 0.94, fill: { color: navy }, line: { type: 'none' } })
    slide.addText(cleanText(s.callout), { x: 0.94, y: 5.78, w: 11.5, h: 0.82, fontSize: 15.5, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
  }
}

// ===========================================================================
// 3. WHITEBOARD SKETCHNOTE — REAL `ROUGH.JS` HAND-DRAWN NOTEBOOK WITH
//    CONTENT-HUGGING VERTICALLY CENTERED BOXES & 17–19PT LEGIBLE TYPE!
// ===========================================================================

function renderWhiteboardCover(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme
): void {
  const slide = pptx.addSlide()
  const { eyebrow, subtitle, meta } = dedupeCoverSubtitle(bp, courseName)
  const ink = '1E293B'
  const pen = theme.accent
  slide.background = { color: 'FDFBF6' }

  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 720, heightPx: 420, strokeHex: ink, roughness: 1.6, strokeWidth: 2.4, seed: 3 }),
    x: 0.55,
    y: 0.5,
    w: 12.23,
    h: 6.5
  })

  slide.addText(eyebrow, {
    x: 1.2,
    y: 1.15,
    w: 10.5,
    h: 0.36,
    fontSize: 13,
    bold: true,
    charSpacing: 2.2,
    color: pen,
    fontFace: 'Avenir Next'
  })
  slide.addText(cleanText(bp.title), {
    x: 1.2,
    y: 1.7,
    w: 10.8,
    h: 2.2,
    fontSize: 48,
    color: ink,
    fontFace: 'Georgia',
    fit: 'shrink'
  })
  slide.addImage({
    data: renderRoughUnderlinePng({ widthPx: 540, heightPx: 32, strokeHex: pen, seed: 11 }),
    x: 1.15,
    y: 3.92,
    w: 6.8,
    h: 0.34
  })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 1.2,
      y: 4.44,
      w: 10.4,
      h: 0.95,
      fontSize: 20,
      color: '475569',
      fontFace: 'Avenir Next',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: 1.2,
      y: 5.95,
      w: 10.4,
      h: 0.36,
      fontSize: 13,
      bold: true,
      color: ink,
      fontFace: 'Avenir Next'
    })
  }
}

function renderWhiteboardSlide(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  photo: WikimediaFigure | null
): void {
  if (s.speakerNotes) slide.addNotes(notesPlainText(s.speakerNotes))
  const ink = '1E293B'
  const muted = '475569'
  const pen1 = theme.accent
  const pen2 = theme.secondary
  const highlightFill = 'FEF3C7'
  const headFont = 'Georgia'
  const bodyFont = 'Avenir Next'

  slide.background = { color: 'FDFBF6' }

  if (s.sectionLabel) {
    slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
      x: 0.72,
      y: 0.34,
      w: 11.5,
      h: 0.28,
      fontSize: 11,
      bold: true,
      charSpacing: 1.8,
      color: pen1,
      fontFace: bodyFont
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.72,
    y: s.sectionLabel ? 0.64 : 0.4,
    w: 11.8,
    h: 0.78,
    fontSize: 32,
    color: ink,
    fontFace: headFont,
    valign: 'middle',
    fit: 'shrink'
  })
  slide.addImage({
    data: renderRoughUnderlinePng({ widthPx: 500, heightPx: 24, strokeHex: pen1, seed: slideNum * 7 }),
    x: 0.7,
    y: s.sectionLabel ? 1.4 : 1.18,
    w: 5.2,
    h: 0.22
  })
  const topY = s.sectionLabel ? 1.82 : 1.6

  slide.addText(`${cleanText(bp.title)}${courseName ? `  ·  ${cleanText(courseName)}` : ''}`, {
    x: 0.72,
    y: 7.02,
    w: 9.8,
    h: 0.26,
    fontSize: 10.5,
    color: muted,
    fontFace: bodyFont
  })
  slide.addText(String(slideNum), {
    x: 11.55,
    y: 7.02,
    w: 1.05,
    h: 0.26,
    fontSize: 11,
    bold: true,
    color: ink,
    fontFace: bodyFont,
    align: 'right'
  })

  if (photo?.dataUri) {
    slide.addImage({ data: photo.dataUri, x: 7.1, y: topY + 0.05, w: 5.5, h: 4.7, sizing: { type: 'cover', w: 5.5, h: 4.7 } })
    slide.addImage({
      data: renderRoughBoxPng({ widthPx: 460, heightPx: 400, strokeHex: ink, roughness: 1.5, strokeWidth: 2.2, seed: slideNum + 5 }),
      x: 7.0,
      y: topY - 0.04,
      w: 5.7,
      h: 4.88
    })
    slide.addText(photo.attribution, { x: 7.1, y: topY + 4.86, w: 5.5, h: 0.28, fontSize: 10, color: muted, fontFace: bodyFont, align: 'right' })
    const pts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, pts, { x: 0.72, y: topY + 0.14, w: 6.0, h: 4.8 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 17.5, marker: '→', spaceAfter: 16 })
    return
  }

  // Metrics: Hand-circled 44pt KPIs + balanced 2-column 16pt sketched field-notes card below!
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const ms = s.metrics.slice(0, 3)
    const cw = 11.88 / ms.length
    ms.forEach((m, idx) => {
      const x = 0.72 + idx * cw
      slide.addImage({
        data: renderRoughCirclePng({
          widthPx: 280,
          heightPx: 145,
          strokeHex: idx === 0 ? pen1 : pen2,
          fillHex: idx === 0 ? highlightFill : undefined,
          seed: slideNum * 5 + idx
        }),
        x: x + 0.14,
        y: topY,
        w: Math.min(3.5, cw - 0.3),
        h: 1.62
      })
      slide.addText(cleanText(m.value), {
        x: x + 0.2,
        y: topY + 0.24,
        w: Math.min(3.38, cw - 0.42),
        h: 1.1,
        fontSize: cleanText(m.value).length > 8 ? 28 : 42,
        bold: true,
        color: ink,
        fontFace: headFont,
        align: 'center',
        valign: 'middle',
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.18,
        y: topY + 1.72,
        w: cw - 0.36,
        h: 0.56,
        fontSize: 15.5,
        bold: true,
        color: ink,
        fontFace: bodyFont,
        align: 'center',
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.18,
          y: topY + 2.28,
          w: cw - 0.36,
          h: 0.36,
          fontSize: 11.5,
          color: muted,
          fontFace: bodyFont,
          align: 'center',
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      slide.addImage({
        data: renderRoughBoxPng({ widthPx: 700, heightPx: 180, strokeHex: ink, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.5, seed: slideNum + 9 }),
        x: 0.72,
        y: topY + 2.78,
        w: 11.88,
        h: 2.2
      })
      const mid = Math.ceil(s.bullets.length / 2)
      addOpenTypographicList(slide, s.bullets.slice(0, mid), { x: 1.04, y: topY + 2.98, w: 5.45, h: 1.8 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 15.5, marker: '→', spaceAfter: 10 })
      addOpenTypographicList(slide, s.bullets.slice(mid), { x: 6.75, y: topY + 2.98, w: 5.55, h: 1.8 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 15.5, marker: '→', spaceAfter: 10 })
    }
    return
  }

  // Chart-Split: Crisp 15pt-labeled Rough.js hachure chart + legible 15.5pt sketched field-notes card!
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.72, y: topY + 0.08, w: hasB ? 7.3 : 11.88, h: 4.8 }, {
        fontFace: bodyFont,
        textColor: ink,
        mutedColor: muted,
        ruleColor: 'E2E8F0',
        primaryBar: pen2,
        secondaryBar: pen1,
        roughMode: true
      })
      if (hasB) {
        slide.addImage({
          data: renderRoughBoxPng({ widthPx: 380, heightPx: 430, strokeHex: ink, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.6, seed: slideNum + 13 }),
          x: 8.22,
          y: topY + 0.02,
          w: 4.38,
          h: 4.92
        })
        slide.addText(cleanText(s.rightHeading || 'Field notes'), {
          x: 8.54,
          y: topY + 0.28,
          w: 3.74,
          h: 0.42,
          fontSize: 17.5,
          bold: true,
          color: pen1,
          fontFace: headFont
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.54, y: topY + 0.82, w: 3.74, h: 3.94 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 15, marker: '→', spaceAfter: 11 })
      }
      return
    }
  }

  // Diagram / Process / Timeline / Comparison: CONTENT-HUGGING Rough.js boxes vertically centered (ZERO half-empty boxes!)
  if (s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 4)
    const showArrows = s.layout === 'diagram' || s.layout === 'process' || s.layout === 'timeline'
    const arrowW = showArrows ? 0.56 : 0.26
    const cw = (11.88 - arrowW * (steps.length - 1)) / steps.length
    const detailFs = 16.5
    const maxTextH = Math.max(
      ...steps.map((st) => 1.2 + estimateWrappedHeightIn(st.detail || '', cw - 0.5, detailFs, 1.3))
    )
    const availH = s.callout || s.bullets.length > 0 ? 3.55 : 4.75
    const ch = Math.min(availH, Math.max(2.55, maxTextH + 0.55))
    const startY = topY + (availH - ch) / 2

    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (cw + arrowW)
      const isHi = idx === steps.length - 1 || /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${st.stepTitle} ${st.detail || ''}`)
      slide.addImage({
        data: renderRoughBoxPng({
          widthPx: 320,
          heightPx: Math.round(ch * 96),
          strokeHex: isHi ? pen1 : ink,
          fillHex: isHi ? highlightFill : undefined,
          fillStyle: 'hachure',
          roughness: 1.55,
          seed: slideNum * 13 + idx
        }),
        x,
        y: startY,
        w: cw,
        h: ch
      })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.24,
        y: startY + 0.28,
        w: cw - 0.48,
        h: 0.68,
        fontSize: 18,
        bold: true,
        color: isHi ? pen1 : ink,
        fontFace: headFont,
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.24,
          y: startY + 1.04,
          w: cw - 0.48,
          h: ch - 1.24,
          fontSize: detailFs,
          color: ink,
          fontFace: bodyFont,
          lineSpacingMultiple: 1.28,
          fit: 'shrink'
        })
      }
      if (showArrows && idx < steps.length - 1) {
        slide.addImage({
          data: renderRoughArrowPng({ widthPx: 76, heightPx: 46, strokeHex: pen1, seed: slideNum + idx }),
          x: x + cw + 0.04,
          y: startY + ch / 2 - 0.16,
          w: arrowW - 0.08,
          h: 0.36
        })
      }
    })
    if (s.callout || s.bullets.length > 0) {
      const lowY = topY + availH + 0.26
      slide.addImage({
        data: renderRoughBoxPng({ widthPx: 700, heightPx: 112, strokeHex: pen2, fillHex: 'E0F2FE', fillStyle: 'hachure', roughness: 1.4, seed: slideNum + 23 }),
        x: 0.72,
        y: lowY,
        w: 11.88,
        h: 1.12
      })
      slide.addText(cleanText(s.callout || s.bullets.join(' · ')), {
        x: 1.04,
        y: lowY + 0.14,
        w: 11.24,
        h: 0.84,
        fontSize: 16,
        italic: true,
        color: ink,
        fontFace: headFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  // Statement: Big sketched highlighter pull-quote box + 17.5pt notes underneath
  if (s.layout === 'statement') {
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addImage({
      data: renderRoughBoxPng({ widthPx: 700, heightPx: 230, strokeHex: pen1, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.65, strokeWidth: 2.8, seed: slideNum + 3 }),
      x: 0.72,
      y: topY + 0.08,
      w: 11.88,
      h: 2.38
    })
    slide.addText(`“${cleanText(quote)}”`, {
      x: 1.12,
      y: topY + 0.3,
      w: 11.08,
      h: 1.94,
      fontSize: 25,
      italic: true,
      color: ink,
      fontFace: headFont,
      valign: 'middle',
      fit: 'shrink'
    })
    if (rest.length > 0) {
      addOpenTypographicList(slide, rest, { x: 0.9, y: topY + 2.74, w: 11.48, h: 2.2 }, { fontFace: bodyFont, textColor: ink, accentColor: pen2, fontSize: 17.5, marker: '→', spaceAfter: 14 })
    }
    return
  }

  // Two-Column / Bullets: Content-hugging Rough.js dual sketch frames with 17.5pt type!
  const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
  const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))
  const availH = s.callout ? 3.85 : 4.82
  const estL = (s.leftHeading ? 0.65 : 0.2) + left.reduce((acc, b) => acc + estimateWrappedHeightIn(b, 5.0, 17.5, 1.32) + 0.22, 0)
  const estR = (s.rightHeading ? 0.65 : 0.2) + right.reduce((acc, b) => acc + estimateWrappedHeightIn(b, 5.0, 17.5, 1.32) + 0.22, 0)
  const boxH = Math.min(availH, Math.max(3.2, Math.max(estL, estR) + 0.65))
  const boxY = topY + (availH - boxH) / 2

  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 440, heightPx: Math.round(boxH * 96), strokeHex: ink, roughness: 1.5, seed: slideNum + 1 }),
    x: 0.72,
    y: boxY,
    w: 5.72,
    h: boxH
  })
  if (s.leftHeading) {
    slide.addText(cleanText(s.leftHeading), { x: 1.06, y: boxY + 0.28, w: 5.05, h: 0.44, fontSize: 19, bold: true, color: pen2, fontFace: headFont })
  }
  addOpenTypographicList(slide, left, { x: 1.06, y: boxY + (s.leftHeading ? 0.84 : 0.34), w: 5.05, h: boxH - (s.leftHeading ? 1.02 : 0.56) }, { fontFace: bodyFont, textColor: ink, accentColor: pen2, fontSize: 17.5, marker: '→', spaceAfter: 14 })

  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 440, heightPx: Math.round(boxH * 96), strokeHex: pen1, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.5, seed: slideNum + 2 }),
    x: 6.88,
    y: boxY,
    w: 5.72,
    h: boxH
  })
  if (s.rightHeading) {
    slide.addText(cleanText(s.rightHeading), { x: 7.22, y: boxY + 0.28, w: 5.05, h: 0.44, fontSize: 19, bold: true, color: pen1, fontFace: headFont })
  }
  addOpenTypographicList(slide, right, { x: 7.22, y: boxY + (s.rightHeading ? 0.84 : 0.34), w: 5.05, h: boxH - (s.rightHeading ? 1.02 : 0.56) }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 17.5, marker: '→', spaceAfter: 14 })

  if (s.callout) {
    slide.addText(cleanText(s.callout), { x: 0.82, y: topY + availH + 0.14, w: 11.68, h: 0.82, fontSize: 16.5, italic: true, color: ink, fontFace: headFont, valign: 'middle' })
  }
}

// ===========================================================================
// 4. PHOTO EDITORIAL — HIGH-CONTRAST MAGAZINE LOOKBOOK (ZERO ICONS)
// ===========================================================================

function renderPhotoEditorialCover(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme,
  coverPhoto: WikimediaFigure | null
): void {
  const slide = pptx.addSlide()
  const { eyebrow, subtitle, meta } = dedupeCoverSubtitle(bp, courseName)
  slide.background = { color: '111317' }
  if (coverPhoto?.dataUri) {
    slide.addImage({ data: coverPhoto.dataUri, x: 5.8, y: 0, w: 7.53, h: 7.5, sizing: { type: 'cover', w: 7.53, h: 7.5 } })
  } else {
    slide.addShape('rect', { x: 12.45, y: 0, w: 0.88, h: 7.5, fill: { color: theme.accent }, line: { type: 'none' } })
  }
  slide.addText(eyebrow, { x: 0.88, y: 1.4, w: 8.0, h: 0.34, fontSize: 12, bold: true, charSpacing: 2.4, color: theme.highlight, fontFace: 'Avenir Next' })
  slide.addText(cleanText(bp.title), {
    x: 0.88,
    y: 1.92,
    w: coverPhoto?.dataUri ? 4.6 : 10.6,
    h: 2.7,
    fontSize: 52,
    color: 'FFFFFF',
    fontFace: 'Georgia',
    fit: 'shrink'
  })
  if (subtitle) {
    slide.addText(subtitle, { x: 0.88, y: 4.82, w: coverPhoto?.dataUri ? 4.5 : 8.5, h: 0.95, fontSize: 20, color: 'CBD5E1', fontFace: 'Avenir Next', fit: 'shrink' })
  }
  if (meta) {
    slide.addText(meta, { x: 0.88, y: 6.32, w: 4.8, h: 0.36, fontSize: 13, bold: true, color: 'FFFFFF', fontFace: 'Avenir Next' })
  }
}

/**
 * Public entry point used by `pptx-builder.ts` for all non-card Visual Languages.
 */
export function renderDeckInVisualLanguage(params: {
  pptx: PptxGenJS
  language: VisualLanguageId
  bp: DeliverableBlueprint
  courseName: string
  theme: DeckTheme
  coverPhoto: WikimediaFigure | null
  slidePhotos: Map<number, WikimediaFigure>
}): boolean {
  const { pptx, language, bp, courseName, theme, coverPhoto, slidePhotos } = params
  if (language === 'modern-studio') return false

  const rhythms = assignSlideRhythms(bp.slides)

  if (language === 'swiss-editorial') {
    renderSwissCover(pptx, bp, courseName, theme, coverPhoto)
    bp.slides.forEach((s, idx) => {
      renderSwissSlide(pptx.addSlide(), bp, courseName, s, theme, idx + 2, rhythms[idx], slidePhotos.get(idx) ?? null)
    })
  } else if (language === 'consulting-brief') {
    renderConsultingCover(pptx, bp, courseName, theme)
    bp.slides.forEach((s, idx) => {
      renderConsultingSlide(pptx.addSlide(), bp, courseName, s, theme, idx + 2, slidePhotos.get(idx) ?? null)
    })
  } else if (language === 'whiteboard-sketch') {
    renderWhiteboardCover(pptx, bp, courseName, theme)
    bp.slides.forEach((s, idx) => {
      renderWhiteboardSlide(pptx.addSlide(), bp, courseName, s, theme, idx + 2, slidePhotos.get(idx) ?? null)
    })
  } else {
    renderPhotoEditorialCover(pptx, bp, courseName, theme, coverPhoto)
    bp.slides.forEach((s, idx) => {
      const slide = pptx.addSlide()
      const photo = slidePhotos.get(idx) ?? null
      if (!photo && (s.layout === 'statement' || (idx % 3 === 1 && s.layout === 'bullets' && s.bullets.length <= 4))) {
        renderSwissSlide(slide, bp, courseName, { ...s, layout: 'statement' }, theme, idx + 2, rhythms[idx], null)
      } else {
        renderSwissSlide(slide, bp, courseName, s, theme, idx + 2, rhythms[idx], photo)
      }
    })
  }

  if (bp.citations.length > 0) {
    const ref = pptx.addSlide()
    const bg = language === 'whiteboard-sketch' ? 'FDFBF6' : language === 'consulting-brief' ? 'FFFFFF' : 'FAF9F6'
    ref.background = { color: bg }
    const headFont = language === 'consulting-brief' ? 'Helvetica Neue' : 'Georgia'
    const bodyFont = language === 'whiteboard-sketch' ? 'Avenir Next' : 'Helvetica Neue'
    ref.addText('References', {
      x: 0.72,
      y: 0.5,
      w: 11.8,
      h: 0.74,
      fontSize: language === 'consulting-brief' ? 28 : 34,
      bold: language === 'consulting-brief',
      color: '111827',
      fontFace: headFont
    })
    if (language === 'whiteboard-sketch') {
      ref.addImage({
        data: renderRoughUnderlinePng({ widthPx: 420, heightPx: 22, strokeHex: theme.accent, seed: 99 }),
        x: 0.7,
        y: 1.24,
        w: 3.8,
        h: 0.2
      })
    } else {
      ref.addShape('rect', { x: 0.72, y: 1.34, w: 11.88, h: 0.02, fill: { color: 'CBD5E1' }, line: { type: 'none' } })
    }
    const items: PptxGenJS.TextProps[] = bp.citations.slice(0, 12).map((c, i) => ({
      text: `${i + 1}.  ${cleanText(c)}`,
      options: {
        fontSize: bp.citations.length > 8 ? 11.5 : 13,
        color: '1E293B',
        fontFace: bodyFont,
        breakLine: true,
        paraSpaceAfter: bp.citations.length > 8 ? 7 : 10
      }
    }))
    ref.addText(items, { x: 0.72, y: 1.58, w: 11.88, h: 5.2, valign: 'top', fit: 'shrink' })
    ref.addText(String(bp.slides.length + 2), {
      x: 11.55,
      y: 7.02,
      w: 1.05,
      h: 0.28,
      fontSize: 11,
      bold: true,
      color: '475569',
      fontFace: bodyFont,
      align: 'right'
    })
  }

  return true
}
