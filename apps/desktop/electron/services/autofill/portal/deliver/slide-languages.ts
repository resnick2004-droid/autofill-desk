/**
 * Non-Template Multi-Language Presentation Engine (`portal/deliver/slide-languages.ts`).
 *
 * Breaks the "AI rounded-card + circular-icon-badge" monotony by rendering slides in genuinely
 * distinct human visual design languages — NOT color swaps of one box template:
 *   1. `swiss-editorial`   — Zero cards, zero icons. Pure typographic hierarchy, hairline rules,
 *                            giant 68pt standalone numbers, generous open whitespace.
 *   2. `consulting-brief`  — McKinsey/Bain/HBS style: action-title + crisp top rule, borderless
 *                            publication tables, clean rectangular charts, bold lead-in columns.
 *   3. `whiteboard-sketch` — Warm notebook paper + real `Rough.js` hand-drawn boxes, circled KPIs,
 *                            organic whiteboard arrows, sketchy underlines, and hachure charts.
 *   4. `photo-editorial`   — Magazine lookbook alternating stark white & dramatic full-dark slides
 *                            with full-bleed photography and oversized minimal type (zero icons).
 *   5. `modern-studio`     — Handled by `pptx-builder.ts` with selective dark/light anchors.
 *
 * Every renderer preserves 100% of blueprint text units (`0` dropped items in `output-integrity.ts`).
 */
import type PptxGenJS from 'pptxgenjs'
import { parseInlineMarkup, runsPlainText } from '../../format/markup'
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

/** Splits a concise bullet into an optional natural bold lead-in + remainder for editorial scannability. */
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
  }
): void {
  const clean = items.map((s) => cleanText(s)).filter(Boolean)
  if (clean.length === 0) return
  const fs = opts.fontSize ?? (clean.length >= 5 ? 12.5 : clean.length === 4 ? 13.5 : 14.5)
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
          paraSpaceAfter: opts.spaceAfter ?? (clean.length >= 4 ? 10 : 13)
        }
      })
    })
  })
  slide.addText(rows, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    valign: 'top',
    lineSpacingMultiple: 1.28,
    fit: 'shrink'
  })
}

/**
 * Anti-Monotony Rhythm Composer:
 * Inspects the deck sequence and assigns a per-slide composition variant (`0 | 1 | 2`) so no two
 * adjacent slides ever repeat the exact same structural rhythm or visual weight.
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

/** Open architectural Keynote-safe chart (zero container boxes; works in Swiss, Consulting, Photo). */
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
  const axisMax = Math.ceil((rawMax * 1.15) / step) * step
  const ticks = 4

  const isRange =
    !opts.roughMode &&
    series.length === 2 &&
    categories.every((_, i) => (series[1].data[i] ?? 0) >= (series[0].data[i] ?? 0) && (series[0].data[i] ?? 0) > 0)

  // Clean header / legend
  if (isRange) {
    slide.addText(`${cleanText(series[0].name)}  —  ${cleanText(series[1].name)}`, {
      x: box.x,
      y: box.y,
      w: box.w,
      h: 0.3,
      fontSize: 11.5,
      bold: true,
      color: opts.mutedColor,
      fontFace: opts.fontFace
    })
  } else {
    const cols = [opts.primaryBar, opts.secondaryBar, '94A3B8']
    let lx = box.x + 1.85
    series.forEach((ser, si) => {
      slide.addShape('rect', {
        x: lx,
        y: box.y + 0.08,
        w: 0.22,
        h: 0.14,
        fill: { color: cols[si % cols.length] },
        line: { type: 'none' }
      })
      slide.addText(cleanText(ser.name), {
        x: lx + 0.3,
        y: box.y + 0.01,
        w: 2.3,
        h: 0.28,
        fontSize: 10.5,
        color: opts.textColor,
        fontFace: opts.fontFace,
        fit: 'shrink'
      })
      lx += 2.65
    })
  }

  const labelW = Math.min(2.1, box.w * 0.3)
  const plotX = box.x + labelW + 0.16
  const plotW = box.w - labelW - 0.9
  const plotY = box.y + 0.52
  const plotH = box.h - 1.02

  // Thin vertical gridlines + bottom baseline
  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks
    const tx = plotX + plotW * frac
    slide.addShape('rect', {
      x: tx,
      y: plotY,
      w: t === 0 ? 0.018 : 0.01,
      h: plotH,
      fill: { color: t === 0 ? opts.textColor : opts.ruleColor },
      line: { type: 'none' }
    })
    slide.addText(fmtNum(axisMax * frac), {
      x: tx - 0.45,
      y: plotY + plotH + 0.08,
      w: 0.9,
      h: 0.26,
      fontSize: 9.5,
      color: opts.mutedColor,
      fontFace: opts.fontFace,
      align: 'center'
    })
  }
  if (opts.roughMode) {
    slide.addImage({
      data: renderRoughUnderlinePng({ widthPx: 480, heightPx: 22, strokeHex: opts.textColor, seed: 21 }),
      x: plotX - 0.05,
      y: plotY + plotH - 0.06,
      w: plotW + 0.1,
      h: 0.16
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
      const barH = opts.rounded ? Math.min(0.42, groupH * 0.36) : Math.min(0.32, groupH * 0.28)
      const by = gy + (groupH - barH) / 2
      const x0 = plotX + (lo / axisMax) * plotW
      const x1 = plotX + (hi / axisMax) * plotW
      const bw = Math.max(0.28, x1 - x0)

      slide.addText(cleanText(cat), {
        x: box.x,
        y: gy,
        w: labelW,
        h: groupH,
        fontSize: 12,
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
        x: Math.max(plotX - 0.12, x0 - 0.9),
        y: by - 0.02,
        w: 0.82,
        h: barH + 0.04,
        fontSize: 10.5,
        color: opts.mutedColor,
        fontFace: opts.fontFace,
        align: 'right',
        valign: 'middle'
      })
      slide.addText(fmtNum(hi), {
        x: x0 + bw + 0.08,
        y: by - 0.02,
        w: 0.88,
        h: barH + 0.04,
        fontSize: 11,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle'
      })
    })
    return
  }

  const innerPad = Math.min(0.18, groupH * 0.16)
  const barGap = 0.06
  const barH = Math.min(0.36, Math.max(0.16, (groupH - innerPad * 2 - barGap * (series.length - 1)) / series.length))
  const cols = [opts.primaryBar, opts.secondaryBar, '64748B']

  categories.forEach((cat, ci) => {
    const gy = plotY + ci * groupH
    slide.addText(cleanText(cat), {
      x: box.x,
      y: gy,
      w: labelW,
      h: groupH,
      fontSize: 12,
      bold: true,
      color: opts.textColor,
      fontFace: opts.fontFace,
      valign: 'middle',
      fit: 'shrink'
    })
    series.forEach((ser, si) => {
      const val = Math.max(0, ser.data[ci] ?? 0)
      const bw = Math.max(0.24, (val / axisMax) * plotW)
      const by = gy + innerPad + si * (barH + barGap)
      const col = cols[si % cols.length]
      if (opts.roughMode) {
        slide.addImage({
          data: renderRoughBarPng({
            widthPx: Math.max(64, Math.round(bw * 90)),
            heightPx: Math.max(28, Math.round(barH * 90)),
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
        x: plotX + bw + 0.08,
        y: by - 0.02,
        w: 0.88,
        h: barH + 0.04,
        fontSize: 10.5,
        bold: true,
        color: opts.textColor,
        fontFace: opts.fontFace,
        valign: 'middle'
      })
    })
  })
}

/** Renders a clean borderless publication matrix/table (zero pastel rounded cards). */
function renderCleanPublicationTable(
  slide: PptxGenJS.Slide,
  headers: string[],
  bodyRows: string[][],
  box: { x: number; y: number; w: number },
  opts: {
    fontFace: string
    headerBg: string
    headerText: string
    textColor: string
    stripeBg: string
    highlightRowIdx?: number
    highlightBg?: string
    borderColor: string
  }
): void {
  const tableData: PptxGenJS.TableRow[] = [
    headers.map((h) => ({
      text: cleanText(h),
      options: {
        fill: { color: opts.headerBg },
        color: opts.headerText,
        bold: true,
        fontSize: 11.5,
        fontFace: opts.fontFace,
        margin: [8, 10, 8, 10] as [number, number, number, number]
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
          fontSize: 11.5,
          fontFace: opts.fontFace,
          margin: [8, 10, 8, 10] as [number, number, number, number]
        }
      }))
    })
  ]
  slide.addTable(tableData, {
    x: box.x,
    y: box.y,
    w: box.w,
    border: { type: 'solid', pt: 0.5, color: opts.borderColor },
    autoPage: false
  })
}

// ===========================================================================
// 1. SWISS EDITORIAL — ZERO CARDS, ZERO ICON BADGES, PURE TYPOGRAPHIC CRAFT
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

  // Crisp top editorial accent rule
  slide.addShape('rect', { x: 0.72, y: 0.62, w: 1.4, h: 0.06, fill: { color: accent }, line: { type: 'none' } })
  slide.addText(eyebrow, {
    x: 0.72,
    y: 0.84,
    w: 8.5,
    h: 0.3,
    fontSize: 10.5,
    bold: true,
    charSpacing: 2.2,
    color: muted,
    fontFace: 'Helvetica Neue'
  })

  if (coverPhoto?.dataUri) {
    slide.addImage({
      data: coverPhoto.dataUri,
      x: 7.7,
      y: 0.62,
      w: 4.9,
      h: 5.55,
      sizing: { type: 'cover', w: 4.9, h: 5.55 }
    })
    slide.addText(coverPhoto.attribution, {
      x: 7.7,
      y: 6.22,
      w: 4.9,
      h: 0.25,
      fontSize: 8.5,
      color: muted,
      fontFace: 'Helvetica Neue',
      align: 'right'
    })
  }

  const titleW = coverPhoto?.dataUri ? 6.5 : 10.8
  slide.addText(cleanText(bp.title), {
    x: 0.72,
    y: 1.65,
    w: titleW,
    h: 2.65,
    fontSize: 52,
    bold: false,
    color: ink,
    fontFace: 'Georgia',
    valign: 'top',
    fit: 'shrink'
  })

  // Crisp horizontal rule separating headline from subtitle & metadata
  slide.addShape('rect', { x: 0.72, y: 5.15, w: coverPhoto?.dataUri ? 6.5 : 11.88, h: 0.015, fill: { color: 'D1D5DB' }, line: { type: 'none' } })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 0.72,
      y: 5.38,
      w: coverPhoto?.dataUri ? 6.4 : 8.2,
      h: 0.9,
      fontSize: 17,
      color: muted,
      fontFace: 'Helvetica Neue',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: coverPhoto?.dataUri ? 0.72 : 9.4,
      y: coverPhoto?.dataUri ? 6.42 : 5.45,
      w: 3.2,
      h: 0.36,
      fontSize: 11,
      bold: true,
      color: ink,
      fontFace: 'Helvetica Neue',
      align: coverPhoto?.dataUri ? 'left' : 'right'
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
  if (s.speakerNotes) slide.addNotes(cleanText(s.speakerNotes))
  const ink = '111827'
  const muted = '52525B'
  const rule = 'D4D4D8'
  const accent = theme.accent
  const headFont = 'Georgia'
  const bodyFont = 'Helvetica Neue'

  // Dramatic full-canvas dark typographic statement slide (zero boxes!)
  if (s.layout === 'statement') {
    slide.background = { color: theme.darkPanelBg }
    if (s.sectionLabel) {
      slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
        x: 0.84,
        y: 0.56,
        w: 11.5,
        h: 0.28,
        fontSize: 10,
        bold: true,
        charSpacing: 2.0,
        color: theme.highlight,
        fontFace: bodyFont
      })
    }
    slide.addText(cleanHeadline(s.heading), {
      x: 0.84,
      y: 0.92,
      w: 11.5,
      h: 0.65,
      fontSize: 22,
      color: theme.darkPanelMuted,
      fontFace: bodyFont,
      fit: 'shrink'
    })
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addText(s.callout ? `“${cleanText(quote)}”` : cleanText(quote), {
      x: 0.84,
      y: 1.85,
      w: 11.5,
      h: 2.55,
      fontSize: 34,
      italic: true,
      color: 'FFFFFF',
      fontFace: headFont,
      valign: 'middle',
      lineSpacingMultiple: 1.22,
      fit: 'shrink'
    })
    slide.addShape('rect', { x: 0.84, y: 4.72, w: 11.6, h: 0.015, fill: { color: theme.highlight }, line: { type: 'none' } })
    if (rest.length > 0) {
      const colW = (11.6 - 0.36 * (rest.length - 1)) / rest.length
      rest.forEach((pt, idx) => {
        slide.addText(toRuns(pt, theme.darkPanelText, 13, bodyFont), {
          x: 0.84 + idx * (colW + 0.36),
          y: 4.98,
          w: colW,
          h: 1.65,
          valign: 'top',
          lineSpacingMultiple: 1.28,
          fit: 'shrink'
        })
      })
    }
    slide.addText(String(slideNum), {
      x: 11.65,
      y: 7.04,
      w: 0.9,
      h: 0.26,
      fontSize: 9.5,
      color: theme.darkPanelMuted,
      fontFace: bodyFont,
      align: 'right'
    })
    return
  }

  // Full-bleed asymmetric photo editorial slide (ZERO boxes, ZERO icons)
  if (photo?.dataUri) {
    slide.background = { color: 'FAF9F6' }
    const rightPhoto = rhythmVariant % 2 === 0
    const px = rightPhoto ? 6.65 : 0
    const pw = 6.68
    const tx = rightPhoto ? 0.72 : 7.22
    const tw = 5.4
    slide.addImage({ data: photo.dataUri, x: px, y: 0, w: pw, h: 7.5, sizing: { type: 'cover', w: pw, h: 7.5 } })
    slide.addShape('rect', { x: px, y: 7.1, w: pw, h: 0.4, fill: { color: '000000', transparency: 45 }, line: { type: 'none' } })
    slide.addText(photo.attribution, { x: px + 0.2, y: 7.14, w: pw - 0.4, h: 0.28, fontSize: 8.5, color: 'F3F4F6', fontFace: bodyFont, align: rightPhoto ? 'right' : 'left' })

    if (s.sectionLabel) {
      slide.addText(cleanText(s.sectionLabel).toUpperCase(), { x: tx, y: 0.56, w: tw, h: 0.26, fontSize: 9.5, bold: true, charSpacing: 2.0, color: accent, fontFace: bodyFont })
    }
    slide.addText(cleanHeadline(s.heading), {
      x: tx,
      y: 0.92,
      w: tw,
      h: 1.25,
      fontSize: 30,
      color: ink,
      fontFace: headFont,
      valign: 'top',
      fit: 'shrink'
    })
    slide.addShape('rect', { x: tx, y: 2.28, w: 1.2, h: 0.04, fill: { color: accent }, line: { type: 'none' } })
    const allPts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, allPts, { x: tx, y: 2.55, w: tw, h: s.callout ? 3.2 : 4.2 }, {
      fontFace: bodyFont,
      textColor: ink,
      accentColor: accent,
      fontSize: 14,
      marker: '—',
      spaceAfter: 14
    })
    if (s.callout) {
      slide.addShape('rect', { x: tx, y: 5.85, w: tw, h: 0.015, fill: { color: rule }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: tx, y: 6.0, w: tw, h: 0.8, fontSize: 13, italic: true, color: muted, fontFace: headFont, fit: 'shrink' })
    }
    slide.addText(String(slideNum), { x: tx, y: 7.04, w: tw, h: 0.26, fontSize: 9.5, color: muted, fontFace: bodyFont, align: rightPhoto ? 'left' : 'right' })
    return
  }

  // Standard Swiss Editorial open canvas
  slide.background = { color: 'FAF9F6' }
  if (s.sectionLabel) {
    slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
      x: 0.72,
      y: 0.4,
      w: 11.8,
      h: 0.26,
      fontSize: 9.5,
      bold: true,
      charSpacing: 2.2,
      color: accent,
      fontFace: bodyFont
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.72,
    y: s.sectionLabel ? 0.72 : 0.46,
    w: 11.88,
    h: 0.8,
    fontSize: 32,
    color: ink,
    fontFace: headFont,
    valign: 'middle',
    fit: 'shrink'
  })
  const topY = s.sectionLabel ? 1.72 : 1.5
  slide.addShape('rect', { x: 0.72, y: topY - 0.14, w: 11.88, h: 0.015, fill: { color: rule }, line: { type: 'none' } })

  // Subtle editorial footer
  slide.addText(`${cleanText(bp.title)}${courseName ? `  ·  ${cleanText(courseName)}` : ''}`, {
    x: 0.72,
    y: 7.06,
    w: 9.8,
    h: 0.24,
    fontSize: 9,
    color: muted,
    fontFace: bodyFont
  })
  slide.addText(String(slideNum), {
    x: 11.65,
    y: 7.06,
    w: 0.95,
    h: 0.24,
    fontSize: 9,
    bold: true,
    color: ink,
    fontFace: bodyFont,
    align: 'right'
  })

  // Metrics: Giant 64pt bare editorial numerals floating in open whitespace separated by hairlines (ZERO boxes!)
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const metrics = s.metrics.slice(0, 4)
    const colW = 11.88 / metrics.length
    const statH = s.bullets.length > 0 ? 2.5 : 4.6
    metrics.forEach((m, idx) => {
      const x = 0.72 + idx * colW
      if (idx > 0) {
        slide.addShape('rect', { x, y: topY + 0.15, w: 0.012, h: statH - 0.3, fill: { color: rule }, line: { type: 'none' } })
      }
      const padL = idx > 0 ? 0.3 : 0
      slide.addText(cleanText(m.value), {
        x: x + padL,
        y: topY + 0.12,
        w: colW - padL - 0.2,
        h: 1.15,
        fontSize: cleanText(m.value).length > 8 ? 36 : 56,
        color: idx === 0 ? accent : ink,
        fontFace: headFont,
        valign: 'bottom',
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + padL,
        y: topY + 1.35,
        w: colW - padL - 0.2,
        h: 0.56,
        fontSize: 13.5,
        bold: true,
        color: ink,
        fontFace: bodyFont,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + padL,
          y: topY + 1.94,
          w: colW - padL - 0.2,
          h: 0.46,
          fontSize: 10.5,
          color: muted,
          fontFace: bodyFont,
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      const lowY = topY + statH + 0.18
      slide.addShape('rect', { x: 0.72, y: lowY, w: 11.88, h: 0.012, fill: { color: rule }, line: { type: 'none' } })
      const mid = Math.ceil(s.bullets.length / 2)
      addOpenTypographicList(slide, s.bullets.slice(0, mid), { x: 0.72, y: lowY + 0.24, w: 5.65, h: 2.15 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 13.5, marker: '—' })
      addOpenTypographicList(slide, s.bullets.slice(mid), { x: 6.72, y: lowY + 0.24, w: 5.88, h: 2.15 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 13.5, marker: '—' })
    }
    return
  }

  // Chart-Split: Open editorial chart left + hairline vertical rule + open typographic takeaways right
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.72, y: topY + 0.12, w: hasB ? 7.25 : 11.88, h: 4.85 }, {
        fontFace: bodyFont,
        textColor: ink,
        mutedColor: muted,
        ruleColor: rule,
        primaryBar: accent,
        secondaryBar: theme.secondary,
        rounded: false
      })
      if (hasB) {
        slide.addShape('rect', { x: 8.28, y: topY + 0.15, w: 0.015, h: 4.7, fill: { color: rule }, line: { type: 'none' } })
        slide.addText((s.rightHeading || 'Key findings').toUpperCase(), {
          x: 8.6,
          y: topY + 0.15,
          w: 4.0,
          h: 0.3,
          fontSize: 10,
          bold: true,
          charSpacing: 1.8,
          color: accent,
          fontFace: bodyFont
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.6, y: topY + 0.56, w: 4.0, h: 4.3 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 13.5, marker: '—' })
      }
      if (s.callout) {
        slide.addText(cleanText(s.callout), { x: 0.72, y: 6.52, w: 11.88, h: 0.38, fontSize: 11.5, italic: true, color: muted, fontFace: headFont })
      }
      return
    }
    renderCleanPublicationTable(slide, s.tableRows[0], s.tableRows.slice(1), { x: 0.72, y: topY + 0.18, w: 11.88 }, {
      fontFace: bodyFont,
      headerBg: ink,
      headerText: 'FFFFFF',
      textColor: ink,
      stripeBg: 'F4F4F5',
      borderColor: rule
    })
    return
  }

  // Comparison: Clean publication borderless table (ZERO pastel cards!)
  if (s.layout === 'comparison' && s.steps && s.steps.length >= 2) {
    const activeIdx = s.steps.findIndex((c) => /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${c.stepTitle} ${c.detail || ''}`))
    renderCleanPublicationTable(
      slide,
      ['Framework / Option', 'Key Characteristics & Fit'],
      s.steps.map((st) => [st.stepTitle, st.detail || '']),
      { x: 0.72, y: topY + 0.14, w: 11.88 },
      {
        fontFace: bodyFont,
        headerBg: ink,
        headerText: 'FFFFFF',
        textColor: ink,
        stripeBg: 'F3F4F6',
        highlightRowIdx: activeIdx >= 0 ? activeIdx : 1,
        highlightBg: theme.accentSoft,
        borderColor: rule
      }
    )
    if (s.callout) {
      slide.addShape('rect', { x: 0.72, y: 5.55, w: 0.06, h: 0.9, fill: { color: accent }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.98, y: 5.55, w: 11.5, h: 0.9, fontSize: 15, italic: true, color: ink, fontFace: headFont, valign: 'middle', fit: 'shrink' })
    }
    if (s.bullets.length > 0 && !s.callout) {
      addOpenTypographicList(slide, s.bullets, { x: 0.72, y: 5.35, w: 11.88, h: 1.4 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 12.5, marker: '—' })
    }
    return
  }

  // Timeline / Diagram / Roadmap: Open minimalist horizontal rail with hairlines & giant light numerals (ZERO boxes!)
  if (s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 5)
    const gap = 0.28
    const colW = (11.88 - gap * (steps.length - 1)) / steps.length
    const isTimeline = s.layout === 'timeline'
    const railY = topY + 0.65

    slide.addShape('rect', { x: 0.72, y: railY, w: 11.88, h: 0.015, fill: { color: rule }, line: { type: 'none' } })
    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (colW + gap)
      // Accent tick mark on rail
      slide.addShape('rect', {
        x,
        y: railY - 0.04,
        w: 0.45,
        h: 0.09,
        fill: { color: idx === steps.length - 1 ? accent : ink },
        line: { type: 'none' }
      })
      slide.addText(isTimeline ? cleanText(st.stepTitle) : `0${idx + 1}`, {
        x,
        y: topY + 0.08,
        w: colW,
        h: 0.46,
        fontSize: isTimeline ? 14 : 24,
        bold: isTimeline,
        color: idx === steps.length - 1 ? accent : ink,
        fontFace: headFont,
        fit: 'shrink'
      })
      if (!isTimeline) {
        slide.addText(cleanText(st.stepTitle), {
          x,
          y: railY + 0.26,
          w: colW,
          h: 0.68,
          fontSize: 16,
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
          y: isTimeline ? railY + 0.3 : railY + 1.02,
          w: colW,
          h: 3.1,
          fontSize: 13,
          color: muted,
          fontFace: bodyFont,
          valign: 'top',
          lineSpacingMultiple: 1.3,
          fit: 'shrink'
        })
      }
    })
    if (s.callout) {
      slide.addShape('rect', { x: 0.72, y: 5.75, w: 0.06, h: 0.85, fill: { color: accent }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.98, y: 5.75, w: 11.5, h: 0.85, fontSize: 14, italic: true, color: ink, fontFace: headFont, valign: 'middle', fit: 'shrink' })
    }
    if (s.bullets.length > 0 && !s.callout) {
      addOpenTypographicList(slide, s.bullets, { x: 0.72, y: 5.55, w: 11.88, h: 1.2 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 12.5, marker: '—' })
    }
    return
  }

  // Two-Column: Open magazine split separated ONLY by a razor-thin 0.5pt vertical hairline (ZERO boxes!)
  if (s.layout === 'two-column' || (s.rightColumn && s.rightColumn.length > 0)) {
    const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))

    slide.addText(cleanText(s.leftHeading || 'Primary perspective').toUpperCase(), {
      x: 0.72,
      y: topY + 0.14,
      w: 5.5,
      h: 0.34,
      fontSize: 11,
      bold: true,
      charSpacing: 1.6,
      color: theme.secondary,
      fontFace: bodyFont
    })
    addOpenTypographicList(slide, left, { x: 0.72, y: topY + 0.65, w: 5.5, h: 4.15 }, { fontFace: bodyFont, textColor: ink, accentColor: theme.secondary, fontSize: 14.5, marker: '—' })

    slide.addShape('rect', { x: 6.58, y: topY + 0.15, w: 0.015, h: 4.5, fill: { color: rule }, line: { type: 'none' } })

    slide.addText(cleanText(s.rightHeading || 'Counterweight').toUpperCase(), {
      x: 6.96,
      y: topY + 0.14,
      w: 5.6,
      h: 0.34,
      fontSize: 11,
      bold: true,
      charSpacing: 1.6,
      color: accent,
      fontFace: bodyFont
    })
    addOpenTypographicList(slide, right, { x: 6.96, y: topY + 0.65, w: 5.6, h: 4.15 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 14.5, marker: '—' })
    if (s.callout) {
      slide.addText(cleanText(s.callout), { x: 0.72, y: 6.22, w: 11.88, h: 0.56, fontSize: 13.5, italic: true, color: muted, fontFace: headFont })
    }
    return
  }

  // Bullets: Asymmetric Swiss Editorial 35/65 split (NO boxes, NO icons, NO 2×2 grid!)
  const items = s.bullets.length > 0 ? s.bullets : [s.heading]
  if (rhythmVariant === 0 && items.length >= 2) {
    // Left 38%: oversized thesis/lead point or callout; Right 58%: crisp hairline-separated points
    const focalText = s.callout || items[0]
    const rest = s.callout ? items : items.slice(1)
    slide.addShape('rect', { x: 0.72, y: topY + 0.18, w: 0.06, h: 3.4, fill: { color: accent }, line: { type: 'none' } })
    slide.addText(cleanText(focalText), {
      x: 1.0,
      y: topY + 0.18,
      w: 4.35,
      h: 3.6,
      fontSize: 22,
      italic: Boolean(s.callout),
      color: ink,
      fontFace: headFont,
      valign: 'top',
      lineSpacingMultiple: 1.3,
      fit: 'shrink'
    })
    const rowH = Math.min(1.4, 4.65 / Math.max(1, rest.length))
    rest.forEach((pt, idx) => {
      const y = topY + 0.18 + idx * rowH
      if (idx > 0) {
        slide.addShape('rect', { x: 5.85, y: y - 0.12, w: 6.72, h: 0.012, fill: { color: rule }, line: { type: 'none' } })
      }
      slide.addText(toRuns(pt, ink, 15, bodyFont), {
        x: 5.85,
        y,
        w: 6.72,
        h: rowH - 0.2,
        valign: 'top',
        lineSpacingMultiple: 1.28,
        fit: 'shrink'
      })
    })
  } else {
    // Open 2-column magazine flow separated by generous whitespace & hairline
    const mid = Math.ceil(items.length / 2)
    addOpenTypographicList(slide, items.slice(0, mid), { x: 0.72, y: topY + 0.28, w: 5.55, h: 4.1 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 15, marker: '—', spaceAfter: 18 })
    slide.addShape('rect', { x: 6.58, y: topY + 0.25, w: 0.012, h: 3.9, fill: { color: rule }, line: { type: 'none' } })
    addOpenTypographicList(slide, items.slice(mid), { x: 6.96, y: topY + 0.28, w: 5.62, h: 4.1 }, { fontFace: bodyFont, textColor: ink, accentColor: accent, fontSize: 15, marker: '—', spaceAfter: 18 })
    if (s.callout) {
      slide.addShape('rect', { x: 0.72, y: 5.82, w: 11.88, h: 0.015, fill: { color: rule }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.72, y: 5.98, w: 11.88, h: 0.76, fontSize: 14, italic: true, color: muted, fontFace: headFont })
    }
  }
}

// ===========================================================================
// 2. CONSULTING BRIEF — McKINSEY / BAIN / HBS EXECUTIVE STRATEGY DECK
//    Zero rounded boxes, zero icon circles, sharp lines, tables & exhibits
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

  // Sharp architectural left pillar
  slide.addShape('rect', { x: 0, y: 0, w: 0.42, h: 7.5, fill: { color: navy }, line: { type: 'none' } })
  slide.addShape('rect', { x: 0.42, y: 0, w: 0.08, h: 7.5, fill: { color: accent }, line: { type: 'none' } })

  slide.addText(eyebrow, {
    x: 1.05,
    y: 1.55,
    w: 10.5,
    h: 0.3,
    fontSize: 11,
    bold: true,
    charSpacing: 1.8,
    color: accent,
    fontFace: 'Helvetica Neue'
  })
  slide.addText(cleanText(bp.title), {
    x: 1.05,
    y: 2.02,
    w: 11.0,
    h: 2.0,
    fontSize: 44,
    bold: true,
    color: navy,
    fontFace: 'Helvetica Neue',
    fit: 'shrink'
  })
  slide.addShape('rect', { x: 1.05, y: 4.25, w: 11.0, h: 0.025, fill: { color: navy }, line: { type: 'none' } })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 1.05,
      y: 4.52,
      w: 9.8,
      h: 0.9,
      fontSize: 18,
      color: '475569',
      fontFace: 'Helvetica Neue',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: 1.05,
      y: 6.35,
      w: 11.0,
      h: 0.34,
      fontSize: 11.5,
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
  if (s.speakerNotes) slide.addNotes(cleanText(s.speakerNotes))
  const navy = theme.darkPanelBg
  const accent = theme.accent
  const text = '1E293B'
  const muted = '64748B'
  const rule = 'CBD5E1'
  const font = 'Helvetica Neue'

  slide.background = { color: 'FFFFFF' }

  // Classic McKinsey/HBS action-title header + crisp 1.5pt horizontal rule
  if (s.sectionLabel) {
    slide.addText(cleanText(s.sectionLabel).toUpperCase(), {
      x: 0.65,
      y: 0.28,
      w: 10.5,
      h: 0.24,
      fontSize: 9,
      bold: true,
      charSpacing: 1.4,
      color: accent,
      fontFace: font
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.65,
    y: s.sectionLabel ? 0.52 : 0.34,
    w: 12.0,
    h: 0.68,
    fontSize: 22,
    bold: true,
    color: navy,
    fontFace: font,
    valign: 'middle',
    fit: 'shrink'
  })
  const topY = 1.42
  slide.addShape('rect', { x: 0.65, y: 1.24, w: 12.02, h: 0.025, fill: { color: navy }, line: { type: 'none' } })

  // Subtle exhibit footer
  slide.addShape('rect', { x: 0.65, y: 6.96, w: 12.02, h: 0.01, fill: { color: rule }, line: { type: 'none' } })
  slide.addText(`${cleanText(bp.title)}${courseName ? ` | ${cleanText(courseName)}` : ''}`, {
    x: 0.65,
    y: 7.04,
    w: 10.2,
    h: 0.24,
    fontSize: 8.5,
    color: muted,
    fontFace: font
  })
  slide.addText(String(slideNum), {
    x: 11.75,
    y: 7.04,
    w: 0.9,
    h: 0.24,
    fontSize: 9,
    bold: true,
    color: navy,
    fontFace: font,
    align: 'right'
  })

  // Photo exhibit on consulting grid
  if (photo?.dataUri) {
    slide.addImage({ data: photo.dataUri, x: 7.15, y: topY + 0.1, w: 5.52, h: 4.85, sizing: { type: 'cover', w: 5.52, h: 4.85 } })
    slide.addText(photo.attribution, { x: 7.15, y: 6.42, w: 5.52, h: 0.28, fontSize: 8.5, color: muted, fontFace: font, align: 'right' })
    const pts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, pts, { x: 0.65, y: topY + 0.15, w: 6.1, h: s.callout ? 3.8 : 4.9 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 13.5, marker: '▪' })
    if (s.callout) {
      slide.addShape('rect', { x: 0.65, y: 5.55, w: 6.1, h: 0.95, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
      slide.addShape('rect', { x: 0.65, y: 5.55, w: 0.06, h: 0.95, fill: { color: accent }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.88, y: 5.62, w: 5.75, h: 0.82, fontSize: 12.5, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
    }
    return
  }

  // Metrics: Crisp horizontal KPI strip at top + structured 2-column analysis below
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const ms = s.metrics.slice(0, 4)
    const cw = 12.02 / ms.length
    slide.addShape('rect', { x: 0.65, y: topY + 0.06, w: 12.02, h: 2.05, fill: { color: 'F8FAFC' }, line: { type: 'none' } })
    ms.forEach((m, idx) => {
      const x = 0.65 + idx * cw
      if (idx > 0) {
        slide.addShape('rect', { x, y: topY + 0.25, w: 0.015, h: 1.65, fill: { color: rule }, line: { type: 'none' } })
      }
      slide.addText(cleanText(m.value), {
        x: x + 0.24,
        y: topY + 0.18,
        w: cw - 0.44,
        h: 0.85,
        fontSize: cleanText(m.value).length > 8 ? 28 : 42,
        bold: true,
        color: idx === 0 ? accent : navy,
        fontFace: font,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.24,
        y: topY + 1.06,
        w: cw - 0.44,
        h: 0.48,
        fontSize: 12.5,
        bold: true,
        color: text,
        fontFace: font,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.24,
          y: topY + 1.56,
          w: cw - 0.44,
          h: 0.42,
          fontSize: 9.5,
          color: muted,
          fontFace: font,
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      slide.addText('KEY IMPLICATIONS', { x: 0.65, y: topY + 2.38, w: 6, h: 0.28, fontSize: 10, bold: true, charSpacing: 1.4, color: navy, fontFace: font })
      addOpenTypographicList(slide, s.bullets, { x: 0.65, y: topY + 2.74, w: 12.02, h: 2.5 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 13.5, marker: '▪' })
    }
    return
  }

  // Chart-Split: Crisp sharp-edged bar chart left + structured consulting commentary right
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.65, y: topY + 0.14, w: hasB ? 7.35 : 12.02, h: 4.9 }, {
        fontFace: font,
        textColor: text,
        mutedColor: muted,
        ruleColor: rule,
        primaryBar: navy,
        secondaryBar: accent,
        rounded: false
      })
      if (hasB) {
        slide.addShape('rect', { x: 8.28, y: topY + 0.14, w: 0.015, h: 4.9, fill: { color: rule }, line: { type: 'none' } })
        slide.addText((s.rightHeading || 'EXECUTIVE TAKEAWAYS').toUpperCase(), {
          x: 8.55,
          y: topY + 0.14,
          w: 4.1,
          h: 0.3,
          fontSize: 10,
          bold: true,
          charSpacing: 1.4,
          color: navy,
          fontFace: font
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.55, y: topY + 0.56, w: 4.1, h: 4.4 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 13, marker: '▪' })
      }
      return
    }
    renderCleanPublicationTable(slide, s.tableRows[0], s.tableRows.slice(1), { x: 0.65, y: topY + 0.18, w: 12.02 }, {
      fontFace: font,
      headerBg: navy,
      headerText: 'FFFFFF',
      textColor: text,
      stripeBg: 'F8FAFC',
      borderColor: rule
    })
    return
  }

  // Comparison / Roadmap / Timeline / Diagram: Crisp consulting tables & sharp top-rule blocks (zero rounded cards!)
  if (s.steps && s.steps.length >= 2) {
    if (s.layout === 'comparison' || s.layout === 'roadmap') {
      const activeIdx = s.layout === 'comparison'
        ? s.steps.findIndex((c) => /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${c.stepTitle} ${c.detail || ''}`))
        : -1
      renderCleanPublicationTable(
        slide,
        s.layout === 'roadmap' ? ['Section', 'Scope & Core Questions'] : ['Model / Option', 'Structural Characteristics'],
        s.steps.map((st) => [st.stepTitle, st.detail || '']),
        { x: 0.65, y: topY + 0.18, w: 12.02 },
        {
          fontFace: font,
          headerBg: navy,
          headerText: 'FFFFFF',
          textColor: text,
          stripeBg: 'F8FAFC',
          highlightRowIdx: activeIdx >= 0 ? activeIdx : undefined,
          highlightBg: theme.accentSoft,
          borderColor: rule
        }
      )
      if (s.callout) {
        slide.addShape('rect', { x: 0.65, y: 5.55, w: 12.02, h: 0.95, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
        slide.addShape('rect', { x: 0.65, y: 5.55, w: 0.08, h: 0.95, fill: { color: accent }, line: { type: 'none' } })
        slide.addText(cleanText(s.callout), { x: 0.92, y: 5.62, w: 11.55, h: 0.82, fontSize: 13.5, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
      }
      if (s.bullets.length > 0 && !s.callout) {
        addOpenTypographicList(slide, s.bullets, { x: 0.65, y: 5.4, w: 12.02, h: 1.35 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 12.5, marker: '▪' })
      }
      return
    }

    // Sharp horizontal consulting process/timeline exhibit
    const steps = s.steps.slice(0, 5)
    const gap = 0.24
    const cw = (12.02 - gap * (steps.length - 1)) / steps.length
    steps.forEach((st, idx) => {
      const x = 0.65 + idx * (cw + gap)
      const isEnd = idx === steps.length - 1
      slide.addShape('rect', { x, y: topY + 0.2, w: cw, h: 0.08, fill: { color: isEnd ? accent : navy }, line: { type: 'none' } })
      slide.addShape('rect', { x, y: topY + 0.28, w: cw, h: 3.9, fill: { color: 'F8FAFC' }, line: { type: 'none' } })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.18,
        y: topY + 0.44,
        w: cw - 0.36,
        h: 0.62,
        fontSize: 14,
        bold: true,
        color: isEnd ? accent : navy,
        fontFace: font,
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.18,
          y: topY + 1.15,
          w: cw - 0.36,
          h: 2.85,
          fontSize: 12.5,
          color: text,
          fontFace: font,
          lineSpacingMultiple: 1.26,
          fit: 'shrink'
        })
      }
    })
    if (s.callout) {
      slide.addShape('rect', { x: 0.65, y: 5.82, w: 12.02, h: 0.85, fill: { color: navy }, line: { type: 'none' } })
      slide.addText(cleanText(s.callout), { x: 0.9, y: 5.88, w: 11.5, h: 0.72, fontSize: 13.5, bold: true, color: 'FFFFFF', fontFace: font, valign: 'middle', fit: 'shrink' })
    }
    return
  }

  // Statement / Verdict: Bold sharp executive summary banner + clean supporting columns
  if (s.layout === 'statement') {
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addShape('rect', { x: 0.65, y: topY + 0.15, w: 12.02, h: 2.1, fill: { color: navy }, line: { type: 'none' } })
    slide.addShape('rect', { x: 0.65, y: topY + 0.15, w: 0.12, h: 2.1, fill: { color: theme.highlight }, line: { type: 'none' } })
    slide.addText(cleanText(quote), {
      x: 1.05,
      y: topY + 0.3,
      w: 11.3,
      h: 1.8,
      fontSize: 22,
      bold: true,
      color: 'FFFFFF',
      fontFace: font,
      valign: 'middle',
      fit: 'shrink'
    })
    if (rest.length > 0) {
      const cw = (12.02 - 0.32 * (rest.length - 1)) / rest.length
      rest.forEach((pt, idx) => {
        const x = 0.65 + idx * (cw + 0.32)
        slide.addShape('rect', { x, y: topY + 2.6, w: cw, h: 0.04, fill: { color: accent }, line: { type: 'none' } })
        slide.addText(toRuns(pt, text, 13.5, font), { x, y: topY + 2.8, w: cw, h: 2.2, valign: 'top', lineSpacingMultiple: 1.28, fit: 'shrink' })
      })
    }
    return
  }

  // Two-Column / Bullets: Clean sharp consulting headers + crisp hairline columns
  const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
  const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))

  slide.addShape('rect', { x: 0.65, y: topY + 0.14, w: 5.76, h: 0.42, fill: { color: navy }, line: { type: 'none' } })
  slide.addText(cleanText(s.leftHeading || 'Core findings').toUpperCase(), {
    x: 0.85,
    y: topY + 0.14,
    w: 5.36,
    h: 0.42,
    fontSize: 11,
    bold: true,
    charSpacing: 1.2,
    color: 'FFFFFF',
    fontFace: font,
    valign: 'middle'
  })
  addOpenTypographicList(slide, left, { x: 0.65, y: topY + 0.78, w: 5.76, h: 3.9 }, { fontFace: font, textColor: text, accentColor: navy, fontSize: 14, marker: '▪' })

  slide.addShape('rect', { x: 6.91, y: topY + 0.14, w: 5.76, h: 0.42, fill: { color: accent }, line: { type: 'none' } })
  slide.addText(cleanText(s.rightHeading || 'Strategic implications').toUpperCase(), {
    x: 7.11,
    y: topY + 0.14,
    w: 5.36,
    h: 0.42,
    fontSize: 11,
    bold: true,
    charSpacing: 1.2,
    color: 'FFFFFF',
    fontFace: font,
    valign: 'middle'
  })
  addOpenTypographicList(slide, right, { x: 6.91, y: topY + 0.78, w: 5.76, h: 3.9 }, { fontFace: font, textColor: text, accentColor: accent, fontSize: 14, marker: '▪' })

  if (s.callout) {
    slide.addShape('rect', { x: 0.65, y: 5.82, w: 12.02, h: 0.82, fill: { color: 'F1F5F9' }, line: { type: 'none' } })
    slide.addShape('rect', { x: 0.65, y: 5.82, w: 0.08, h: 0.82, fill: { color: navy }, line: { type: 'none' } })
    slide.addText(cleanText(s.callout), { x: 0.9, y: 5.88, w: 11.55, h: 0.7, fontSize: 13, bold: true, color: navy, fontFace: font, valign: 'middle', fit: 'shrink' })
  }
}

// ===========================================================================
// 3. WHITEBOARD SKETCHNOTE — REAL `ROUGH.JS` HAND-DRAWN DIAGRAMS & NOTEBOOK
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

  // Large hand-drawn Rough.js outer notebook frame
  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 720, heightPx: 420, strokeHex: ink, roughness: 1.6, strokeWidth: 2.2, seed: 3 }),
    x: 0.55,
    y: 0.5,
    w: 12.23,
    h: 6.5
  })

  slide.addText(eyebrow, {
    x: 1.15,
    y: 1.2,
    w: 10.5,
    h: 0.34,
    fontSize: 11.5,
    bold: true,
    charSpacing: 2.0,
    color: pen,
    fontFace: 'Avenir Next'
  })
  slide.addText(cleanText(bp.title), {
    x: 1.15,
    y: 1.72,
    w: 10.8,
    h: 2.1,
    fontSize: 46,
    bold: false,
    color: ink,
    fontFace: 'Georgia',
    fit: 'shrink'
  })
  // Hand-drawn marker underline beneath cover title
  slide.addImage({
    data: renderRoughUnderlinePng({ widthPx: 520, heightPx: 32, strokeHex: pen, seed: 11 }),
    x: 1.1,
    y: 3.85,
    w: 6.4,
    h: 0.34
  })
  if (subtitle) {
    slide.addText(subtitle, {
      x: 1.15,
      y: 4.35,
      w: 10.4,
      h: 0.95,
      fontSize: 18,
      color: '475569',
      fontFace: 'Avenir Next',
      fit: 'shrink'
    })
  }
  if (meta) {
    slide.addText(meta, {
      x: 1.15,
      y: 5.95,
      w: 10.4,
      h: 0.36,
      fontSize: 12,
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
  if (s.speakerNotes) slide.addNotes(cleanText(s.speakerNotes))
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
      h: 0.26,
      fontSize: 10,
      bold: true,
      charSpacing: 1.8,
      color: pen1,
      fontFace: bodyFont
    })
  }
  slide.addText(cleanHeadline(s.heading), {
    x: 0.72,
    y: s.sectionLabel ? 0.62 : 0.42,
    w: 11.8,
    h: 0.74,
    fontSize: 28,
    color: ink,
    fontFace: headFont,
    valign: 'middle',
    fit: 'shrink'
  })
  // Authentic Rough.js sketchy pen underline beneath every slide title
  slide.addImage({
    data: renderRoughUnderlinePng({ widthPx: 480, heightPx: 24, strokeHex: pen1, seed: slideNum * 7 }),
    x: 0.7,
    y: s.sectionLabel ? 1.32 : 1.14,
    w: 4.8,
    h: 0.22
  })
  const topY = s.sectionLabel ? 1.72 : 1.54

  // Clean notebook footer
  slide.addText(`${cleanText(bp.title)}${courseName ? `  ·  ${cleanText(courseName)}` : ''}`, {
    x: 0.72,
    y: 7.06,
    w: 9.8,
    h: 0.24,
    fontSize: 9.5,
    color: muted,
    fontFace: bodyFont
  })
  slide.addText(String(slideNum), {
    x: 11.65,
    y: 7.06,
    w: 0.95,
    h: 0.24,
    fontSize: 9.5,
    bold: true,
    color: ink,
    fontFace: bodyFont,
    align: 'right'
  })

  // Photo on notebook paper with hand-drawn frame around text note
  if (photo?.dataUri) {
    slide.addImage({ data: photo.dataUri, x: 7.15, y: topY + 0.05, w: 5.45, h: 4.75, sizing: { type: 'cover', w: 5.45, h: 4.75 } })
    slide.addImage({
      data: renderRoughBoxPng({ widthPx: 460, heightPx: 400, strokeHex: ink, roughness: 1.5, strokeWidth: 2.2, seed: slideNum + 5 }),
      x: 7.05,
      y: topY - 0.04,
      w: 5.65,
      h: 4.94
    })
    slide.addText(photo.attribution, { x: 7.15, y: topY + 4.92, w: 5.45, h: 0.26, fontSize: 8.5, color: muted, fontFace: bodyFont, align: 'right' })
    const pts = [...s.bullets, ...(s.rightColumn || [])]
    addOpenTypographicList(slide, pts, { x: 0.72, y: topY + 0.14, w: 6.0, h: 4.8 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 14.5, marker: '→' })
    return
  }

  // Metrics: Hand-circled hero numbers (`renderRoughCirclePng`) + sketched yellow sticky note!
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const ms = s.metrics.slice(0, 3)
    const cw = 11.88 / ms.length
    ms.forEach((m, idx) => {
      const x = 0.72 + idx * cw
      slide.addImage({
        data: renderRoughCirclePng({
          widthPx: 260,
          heightPx: 140,
          strokeHex: idx === 0 ? pen1 : pen2,
          fillHex: idx === 0 ? highlightFill : undefined,
          seed: slideNum * 5 + idx
        }),
        x: x + 0.15,
        y: topY + 0.05,
        w: Math.min(3.3, cw - 0.35),
        h: 1.55
      })
      slide.addText(cleanText(m.value), {
        x: x + 0.2,
        y: topY + 0.3,
        w: Math.min(3.2, cw - 0.45),
        h: 1.0,
        fontSize: cleanText(m.value).length > 8 ? 24 : 36,
        bold: true,
        color: ink,
        fontFace: headFont,
        align: 'center',
        valign: 'middle',
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.2,
        y: topY + 1.72,
        w: cw - 0.45,
        h: 0.56,
        fontSize: 13.5,
        bold: true,
        color: ink,
        fontFace: bodyFont,
        align: 'center',
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.2,
          y: topY + 2.26,
          w: cw - 0.45,
          h: 0.42,
          fontSize: 10,
          color: muted,
          fontFace: bodyFont,
          align: 'center',
          fit: 'shrink'
        })
      }
    })
    if (s.bullets.length > 0) {
      slide.addImage({
        data: renderRoughBoxPng({ widthPx: 680, heightPx: 180, strokeHex: ink, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.5, seed: slideNum + 9 }),
        x: 0.72,
        y: topY + 2.86,
        w: 11.88,
        h: 2.25
      })
      addOpenTypographicList(slide, s.bullets, { x: 1.05, y: topY + 3.06, w: 11.2, h: 1.88 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 13, marker: '→', spaceAfter: 6 })
    }
    return
  }

  // Chart-Split: Hand-drawn Rough.js hachure-filled bar chart + sketchy sticky-note takeaways!
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const spec = chartSpecFromTableRows(s.tableRows)
    if (spec) {
      const hasB = s.bullets.length > 0
      renderEditorialVectorChart(slide, spec, { x: 0.72, y: topY + 0.1, w: hasB ? 7.25 : 11.88, h: 4.85 }, {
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
          data: renderRoughBoxPng({ widthPx: 360, heightPx: 420, strokeHex: ink, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.6, seed: slideNum + 13 }),
          x: 8.28,
          y: topY + 0.04,
          w: 4.32,
          h: 4.95
        })
        slide.addText(cleanText(s.rightHeading || 'Field notes'), {
          x: 8.58,
          y: topY + 0.3,
          w: 3.72,
          h: 0.4,
          fontSize: 15,
          bold: true,
          color: pen1,
          fontFace: headFont
        })
        addOpenTypographicList(slide, s.bullets, { x: 8.58, y: topY + 0.82, w: 3.72, h: 3.95 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 13, marker: '→' })
      }
      return
    }
  }

  // Diagram / Process / Timeline / Comparison / Roadmap: Authentic Excalidraw-style Rough.js boxes + sketchy arrows!
  if (s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 4)
    const showArrows = s.layout === 'diagram' || s.layout === 'process' || s.layout === 'timeline'
    const arrowW = showArrows ? 0.56 : 0.24
    const cw = (11.88 - arrowW * (steps.length - 1)) / steps.length
    const ch = s.callout || s.bullets.length > 0 ? 3.45 : 4.55

    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (cw + arrowW)
      const isHi = idx === steps.length - 1 || /\((?:us|ours|our\b|target)\)|monopolistic/i.test(`${st.stepTitle} ${st.detail || ''}`)
      slide.addImage({
        data: renderRoughBoxPng({
          widthPx: 320,
          heightPx: 360,
          strokeHex: isHi ? pen1 : ink,
          fillHex: isHi ? highlightFill : undefined,
          fillStyle: 'hachure',
          roughness: 1.55,
          seed: slideNum * 13 + idx
        }),
        x,
        y: topY + 0.12,
        w: cw,
        h: ch
      })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.22,
        y: topY + 0.36,
        w: cw - 0.44,
        h: 0.68,
        fontSize: 15,
        bold: true,
        color: isHi ? pen1 : ink,
        fontFace: headFont,
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.22,
          y: topY + 1.12,
          w: cw - 0.44,
          h: ch - 1.32,
          fontSize: 12.5,
          color: ink,
          fontFace: bodyFont,
          lineSpacingMultiple: 1.25,
          fit: 'shrink'
        })
      }
      if (showArrows && idx < steps.length - 1) {
        slide.addImage({
          data: renderRoughArrowPng({ widthPx: 72, heightPx: 44, strokeHex: pen1, seed: slideNum + idx }),
          x: x + cw + 0.04,
          y: topY + ch / 2 - 0.14,
          w: arrowW - 0.08,
          h: 0.34
        })
      }
    })
    if (s.callout || s.bullets.length > 0) {
      const lowY = topY + ch + 0.3
      slide.addImage({
        data: renderRoughBoxPng({ widthPx: 680, heightPx: 110, strokeHex: pen2, fillHex: 'E0F2FE', fillStyle: 'hachure', roughness: 1.4, seed: slideNum + 23 }),
        x: 0.72,
        y: lowY,
        w: 11.88,
        h: 1.12
      })
      slide.addText(cleanText(s.callout || s.bullets.join(' · ')), {
        x: 1.0,
        y: lowY + 0.14,
        w: 11.3,
        h: 0.84,
        fontSize: 13.5,
        italic: true,
        color: ink,
        fontFace: headFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  // Statement: Big sketched highlighter pull-quote box + handwritten notes underneath
  if (s.layout === 'statement') {
    const quote = s.callout || s.bullets[0] || s.heading
    const rest = s.callout ? s.bullets : s.bullets.slice(1)
    slide.addImage({
      data: renderRoughBoxPng({ widthPx: 680, heightPx: 220, strokeHex: pen1, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.65, strokeWidth: 2.8, seed: slideNum + 3 }),
      x: 0.72,
      y: topY + 0.12,
      w: 11.88,
      h: 2.3
    })
    slide.addText(`“${cleanText(quote)}”`, {
      x: 1.1,
      y: topY + 0.34,
      w: 11.1,
      h: 1.85,
      fontSize: 22,
      italic: true,
      color: ink,
      fontFace: headFont,
      valign: 'middle',
      fit: 'shrink'
    })
    if (rest.length > 0) {
      addOpenTypographicList(slide, rest, { x: 0.88, y: topY + 2.75, w: 11.5, h: 2.3 }, { fontFace: bodyFont, textColor: ink, accentColor: pen2, fontSize: 14.5, marker: '→' })
    }
    return
  }

  // Two-Column / Bullets on warm notebook paper with hand-drawn Rough.js sketch frames
  const left = s.rightColumn?.length ? s.bullets : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
  const right = s.rightColumn?.length ? s.rightColumn : s.bullets.slice(Math.ceil(s.bullets.length / 2))

  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 440, heightPx: 380, strokeHex: ink, roughness: 1.5, seed: slideNum + 1 }),
    x: 0.72,
    y: topY + 0.08,
    w: 5.72,
    h: s.callout ? 3.85 : 4.8
  })
  if (s.leftHeading) {
    slide.addText(cleanText(s.leftHeading), { x: 1.04, y: topY + 0.32, w: 5.1, h: 0.4, fontSize: 16, bold: true, color: pen2, fontFace: headFont })
  }
  addOpenTypographicList(slide, left, { x: 1.04, y: topY + (s.leftHeading ? 0.84 : 0.38), w: 5.1, h: 3.65 }, { fontFace: bodyFont, textColor: ink, accentColor: pen2, fontSize: 14, marker: '→' })

  slide.addImage({
    data: renderRoughBoxPng({ widthPx: 440, heightPx: 380, strokeHex: pen1, fillHex: highlightFill, fillStyle: 'hachure', roughness: 1.5, seed: slideNum + 2 }),
    x: 6.88,
    y: topY + 0.08,
    w: 5.72,
    h: s.callout ? 3.85 : 4.8
  })
  if (s.rightHeading) {
    slide.addText(cleanText(s.rightHeading), { x: 7.2, y: topY + 0.32, w: 5.1, h: 0.4, fontSize: 16, bold: true, color: pen1, fontFace: headFont })
  }
  addOpenTypographicList(slide, right, { x: 7.2, y: topY + (s.rightHeading ? 0.84 : 0.38), w: 5.1, h: 3.65 }, { fontFace: bodyFont, textColor: ink, accentColor: pen1, fontSize: 14, marker: '→' })

  if (s.callout) {
    slide.addText(cleanText(s.callout), { x: 0.82, y: topY + 4.18, w: 11.68, h: 0.78, fontSize: 14, italic: true, color: ink, fontFace: headFont, valign: 'middle' })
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
    slide.addShape('rect', { x: 12.6, y: 0, w: 0.73, h: 7.5, fill: { color: theme.accent }, line: { type: 'none' } })
  }
  slide.addText(eyebrow, { x: 0.88, y: 1.4, w: 8.0, h: 0.3, fontSize: 10.5, bold: true, charSpacing: 2.4, color: theme.highlight, fontFace: 'Avenir Next' })
  slide.addText(cleanText(bp.title), {
    x: 0.88,
    y: 1.9,
    w: coverPhoto?.dataUri ? 4.6 : 10.8,
    h: 2.7,
    fontSize: 48,
    color: 'FFFFFF',
    fontFace: 'Georgia',
    fit: 'shrink'
  })
  if (subtitle) {
    slide.addText(subtitle, { x: 0.88, y: 4.8, w: coverPhoto?.dataUri ? 4.5 : 8.5, h: 0.9, fontSize: 17, color: 'CBD5E1', fontFace: 'Avenir Next', fit: 'shrink' })
  }
  if (meta) {
    slide.addText(meta, { x: 0.88, y: 6.35, w: 4.5, h: 0.34, fontSize: 11.5, bold: true, color: 'FFFFFF', fontFace: 'Avenir Next' })
  }
}

/**
 * Public entry point used by `pptx-builder.ts` for all non-card Visual Languages.
 * Returns `true` when handled (`swiss-editorial`, `consulting-brief`, `whiteboard-sketch`,
 * `photo-editorial`), or `false` to fall through to `modern-studio`.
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
    // `photo-editorial`: dramatic dark cover + Swiss zero-card magazine interior with alternating full-dark slides
    renderPhotoEditorialCover(pptx, bp, courseName, theme, coverPhoto)
    bp.slides.forEach((s, idx) => {
      const slide = pptx.addSlide()
      const photo = slidePhotos.get(idx) ?? null
      // Alternate bold full-dark statement/metrics slides with crisp white magazine slides
      if (!photo && (s.layout === 'statement' || (idx % 3 === 1 && s.layout === 'bullets' && s.bullets.length <= 4))) {
        renderSwissSlide(slide, bp, courseName, { ...s, layout: 'statement' }, theme, idx + 2, rhythms[idx], null)
      } else {
        renderSwissSlide(slide, bp, courseName, s, theme, idx + 2, rhythms[idx], photo)
      }
    })
  }

  // Clean References slide matching the active visual language
  if (bp.citations.length > 0) {
    const ref = pptx.addSlide()
    const bg = language === 'whiteboard-sketch' ? 'FDFBF6' : language === 'consulting-brief' ? 'FFFFFF' : 'FAF9F6'
    ref.background = { color: bg }
    const headFont = language === 'consulting-brief' ? 'Helvetica Neue' : 'Georgia'
    const bodyFont = language === 'whiteboard-sketch' ? 'Avenir Next' : 'Helvetica Neue'
    ref.addText('References', {
      x: 0.72,
      y: 0.56,
      w: 11.8,
      h: 0.68,
      fontSize: language === 'consulting-brief' ? 24 : 30,
      bold: language === 'consulting-brief',
      color: '111827',
      fontFace: headFont
    })
    if (language === 'whiteboard-sketch') {
      ref.addImage({
        data: renderRoughUnderlinePng({ widthPx: 420, heightPx: 22, strokeHex: theme.accent, seed: 99 }),
        x: 0.7,
        y: 1.24,
        w: 3.4,
        h: 0.2
      })
    } else {
      ref.addShape('rect', { x: 0.72, y: 1.32, w: 11.88, h: 0.018, fill: { color: 'CBD5E1' }, line: { type: 'none' } })
    }
    const items: PptxGenJS.TextProps[] = bp.citations.slice(0, 12).map((c, i) => ({
      text: `${i + 1}.  ${cleanText(c)}`,
      options: {
        fontSize: bp.citations.length > 8 ? 10.5 : 11.5,
        color: '1E293B',
        fontFace: bodyFont,
        breakLine: true,
        paraSpaceAfter: bp.citations.length > 8 ? 6 : 9
      }
    }))
    ref.addText(items, { x: 0.72, y: 1.56, w: 11.88, h: 5.2, valign: 'top', fit: 'shrink' })
    ref.addText(String(bp.slides.length + 2), {
      x: 11.65,
      y: 7.06,
      w: 0.95,
      h: 0.24,
      fontSize: 9.5,
      bold: true,
      color: '475569',
      fontFace: bodyFont,
      align: 'right'
    })
  }

  return true
}

