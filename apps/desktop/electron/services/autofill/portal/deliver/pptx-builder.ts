/**
 * Publication-grade `.pptx` deck builder (`portal/deliver/pptx-builder.ts`) powered by `pptxgenjs`.
 *
 * Uses 6 distinct domain-matched design systems (`pptx-themes.ts`), native editable PowerPoint
 * charts when numeric data appears, structured KPI cards, process timelines, 2-column comparisons,
 * clean tables, callout banners, and Presenter View speaker notes.
 */
import PptxGenJS from 'pptxgenjs'
import { parseInlineMarkup, runsPlainText } from '../../format/markup'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'
import { selectDeckTheme, type DeckTheme, type DeckThemeId } from './pptx-themes'
import { chartSpecFromTableRows } from './visual-renderer'

function cleanText(raw: string): string {
  return runsPlainText(parseInlineMarkup(String(raw || '')), { links: true }).trim()
}

function toRichRuns(raw: string, baseColor: string, fontSize: number, fontFace: string): PptxGenJS.TextProps[] {
  const parsed = parseInlineMarkup(String(raw || ''))
  if (parsed.length === 0) {
    return [{ text: '', options: { color: baseColor, fontSize, fontFace } }]
  }
  return parsed.map((r) => ({
    text: r.br ? '\n' : r.text,
    options: {
      color: baseColor,
      fontSize,
      fontFace: r.code ? 'Courier New' : fontFace,
      bold: Boolean(r.bold),
      italic: Boolean(r.italic),
      strike: Boolean(r.strike)
    }
  }))
}

function addSlideHeader(
  slide: PptxGenJS.Slide,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number
): void {
  slide.background = { color: theme.slideBg }
  // Crisp top accent rule
  slide.addShape('rect', {
    x: 0,
    y: 0,
    w: 13.33,
    h: 0.08,
    fill: { color: theme.accent },
    line: { color: theme.accent, width: 0 }
  })
  // Category kicker
  if (s.kicker) {
    slide.addText(cleanText(s.kicker).toUpperCase(), {
      x: 0.65,
      y: 0.3,
      w: 10.5,
      h: 0.3,
      fontSize: 10.5,
      bold: true,
      charSpacing: 1.5,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
  }
  // Slide heading
  slide.addText(cleanText(s.heading), {
    x: 0.65,
    y: s.kicker ? 0.6 : 0.38,
    w: 12.0,
    h: 0.72,
    fontSize: 25,
    bold: true,
    color: theme.text,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  // Subtle footer with slide counter
  slide.addText(`${slideNum} / ${totalSlides}`, {
    x: 11.6,
    y: 7.05,
    w: 1.1,
    h: 0.3,
    fontSize: 9.5,
    color: theme.muted,
    fontFace: theme.bodyFont,
    align: 'right'
  })
}

function addBulletsBox(
  slide: PptxGenJS.Slide,
  items: string[],
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme,
  fontSize = 15.5
): void {
  if (items.length === 0) return
  const runs: PptxGenJS.TextProps[] = []
  items.slice(0, 6).forEach((b, idx) => {
    const lineRuns = toRichRuns(b, theme.text, fontSize, theme.bodyFont)
    lineRuns.forEach((lr, rIdx) => {
      runs.push({
        text: lr.text,
        options: {
          ...lr.options,
          ...(rIdx === 0 ? { bullet: { type: 'bullet' }, paraSpaceAfter: 9 } : {}),
          ...(rIdx === lineRuns.length - 1 && idx < items.length - 1 ? { breakLine: true } : {})
        }
      })
    })
  })
  slide.addText(runs, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    valign: 'top',
    fit: 'shrink'
  })
}

function renderContentSlide(
  pptx: PptxGenJS,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number
): void {
  const slide = pptx.addSlide()
  addSlideHeader(slide, s, theme, slideNum, totalSlides)
  if (s.speakerNotes?.trim()) {
    slide.addNotes(cleanText(s.speakerNotes))
  }

  const layout = s.layout || 'bullets'
  const topY = 1.52

  if (layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const cards = s.metrics.slice(0, 3)
    const gap = 0.35
    const cardW = (12.0 - gap * (cards.length - 1)) / cards.length
    cards.forEach((m, idx) => {
      const x = 0.65 + idx * (cardW + gap)
      slide.addShape('roundRect', {
        x,
        y: topY,
        w: cardW,
        h: 2.25,
        rectRadius: 0.12,
        fill: { color: theme.cardBg },
        line: { color: theme.cardBorder, width: 1 }
      })
      slide.addText(cleanText(m.value), {
        x: x + 0.25,
        y: topY + 0.22,
        w: cardW - 0.5,
        h: 0.72,
        fontSize: 30,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.25,
        y: topY + 0.98,
        w: cardW - 0.5,
        h: 0.42,
        fontSize: 13.5,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.detail || ''), {
        x: x + 0.25,
        y: topY + 1.42,
        w: cardW - 0.5,
        h: 0.68,
        fontSize: 11.5,
        color: theme.muted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    })
    addBulletsBox(slide, s.bullets, { x: 0.65, y: 4.05, w: 12.0, h: 2.7 }, theme, 14.5)
    return
  }

  if (layout === 'process' && s.steps && s.steps.length > 0) {
    const steps = s.steps.slice(0, 4)
    const gap = 0.28
    const stepW = (12.0 - gap * (steps.length - 1)) / steps.length
    steps.forEach((st, idx) => {
      const x = 0.65 + idx * (stepW + gap)
      slide.addShape('roundRect', {
        x,
        y: topY + 0.1,
        w: stepW,
        h: 3.45,
        rectRadius: 0.12,
        fill: { color: theme.cardBg },
        line: { color: theme.cardBorder, width: 1 }
      })
      slide.addShape('ellipse', {
        x: x + 0.22,
        y: topY + 0.32,
        w: 0.46,
        h: 0.46,
        fill: { color: theme.accent },
        line: { color: theme.accent, width: 0 }
      })
      slide.addText(String(idx + 1), {
        x: x + 0.22,
        y: topY + 0.34,
        w: 0.46,
        h: 0.42,
        fontSize: 14,
        bold: true,
        color: theme.coverText,
        align: 'center',
        valign: 'middle'
      })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.22,
        y: topY + 0.92,
        w: stepW - 0.44,
        h: 0.55,
        fontSize: 14,
        bold: true,
        color: theme.text,
        fontFace: theme.headingFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(st.detail), {
        x: x + 0.22,
        y: topY + 1.52,
        w: stepW - 0.44,
        h: 1.85,
        fontSize: 12.5,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    })
    if (s.callout) {
      slide.addShape('roundRect', {
        x: 0.65,
        y: 5.38,
        w: 12.0,
        h: 1.25,
        rectRadius: 0.1,
        fill: { color: theme.accentSoft },
        line: { color: theme.accent, width: 1 }
      })
      slide.addText(cleanText(s.callout), {
        x: 0.9,
        y: 5.52,
        w: 11.5,
        h: 0.98,
        fontSize: 14,
        bold: true,
        color: theme.darkSlideMode ? theme.text : theme.accent,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  if (layout === 'table' && s.tableRows && s.tableRows.length >= 2) {
    // If the table contains numeric series, pair a clean compact table on the left with a real
    // native editable PowerPoint chart on the right!
    const chartSpec = chartSpecFromTableRows(s.tableRows)
    const tableW = chartSpec ? 6.15 : 12.0
    const rows: PptxGenJS.TableRow[] = s.tableRows.slice(0, 6).map((row, rIdx) =>
      row.map((cell) => ({
        text: cleanText(cell),
        options: {
          bold: rIdx === 0,
          color: rIdx === 0 ? theme.coverText : theme.text,
          fill: { color: rIdx === 0 ? theme.accent : rIdx % 2 === 0 ? theme.cardBg : theme.slideBg },
          fontSize: chartSpec ? 11.5 : 13,
          fontFace: theme.bodyFont,
          margin: [6, 8, 6, 8] as [number, number, number, number]
        }
      }))
    )
    slide.addTable(rows, {
      x: 0.65,
      y: topY,
      w: tableW,
      border: { pt: 0.75, color: theme.cardBorder },
      valign: 'middle'
    })
    if (chartSpec) {
      const chartData = chartSpec.series.map((ser) => ({
        name: ser.name,
        labels: chartSpec.categories,
        values: ser.data
      }))
      slide.addChart(
        chartSpec.type === 'line' ? pptx.ChartType.line : pptx.ChartType.bar,
        chartData,
        {
          x: 7.05,
          y: topY,
          w: 5.6,
          h: 4.1,
          chartColors: theme.chartPalette,
          showLegend: chartData.length > 1,
          legendPos: 'b',
          catAxisLabelColor: theme.muted,
          valAxisLabelColor: theme.muted,
          valGridLine: { color: theme.cardBorder, size: 0.5 }
        }
      )
    }
    if (s.callout) {
      slide.addText(cleanText(s.callout), {
        x: 0.65,
        y: 5.95,
        w: 12.0,
        h: 0.85,
        fontSize: 13.5,
        italic: true,
        color: theme.muted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    }
    return
  }

  if (layout === 'two-column' && s.rightColumn && s.rightColumn.length > 0) {
    const colW = 5.75
    const drawCol = (x: number, heading: string | undefined, items: string[], accentColor: string): void => {
      slide.addShape('roundRect', {
        x,
        y: topY,
        w: colW,
        h: 5.15,
        rectRadius: 0.12,
        fill: { color: theme.cardBg },
        line: { color: theme.cardBorder, width: 1 }
      })
      slide.addShape('rect', {
        x,
        y: topY,
        w: colW,
        h: 0.08,
        fill: { color: accentColor },
        line: { color: accentColor, width: 0 }
      })
      if (heading) {
        slide.addText(cleanText(heading), {
          x: x + 0.25,
          y: topY + 0.22,
          w: colW - 0.5,
          h: 0.45,
          fontSize: 15,
          bold: true,
          color: accentColor,
          fontFace: theme.headingFont,
          fit: 'shrink'
        })
      }
      addBulletsBox(slide, items, { x: x + 0.25, y: topY + (heading ? 0.78 : 0.3), w: colW - 0.5, h: 4.2 }, theme, 14)
    }
    drawCol(0.65, s.leftHeading, s.bullets, theme.accent)
    drawCol(6.9, s.rightHeading, s.rightColumn, theme.secondary)
    return
  }

  if (layout === 'callout' && s.callout) {
    slide.addShape('roundRect', {
      x: 0.65,
      y: topY,
      w: 12.0,
      h: 1.9,
      rectRadius: 0.12,
      fill: { color: theme.accentSoft },
      line: { color: theme.accent, width: 1.25 }
    })
    if (s.calloutHeading) {
      slide.addText(cleanText(s.calloutHeading).toUpperCase(), {
        x: 0.95,
        y: topY + 0.18,
        w: 11.4,
        h: 0.32,
        fontSize: 11,
        bold: true,
        color: theme.darkSlideMode ? theme.accent : theme.accent,
        fontFace: theme.bodyFont
      })
    }
    slide.addText(cleanText(s.callout), {
      x: 0.95,
      y: topY + (s.calloutHeading ? 0.54 : 0.25),
      w: 11.4,
      h: 1.2,
      fontSize: 18,
      bold: true,
      color: theme.text,
      fontFace: theme.headingFont,
      valign: 'middle',
      fit: 'shrink'
    })
    addBulletsBox(slide, s.bullets, { x: 0.65, y: 3.75, w: 12.0, h: 3.0 }, theme, 15)
    return
  }

  // Default rich bullets layout (with optional bottom takeaway callout)
  addBulletsBox(slide, s.bullets, { x: 0.65, y: topY, w: 12.0, h: s.callout ? 4.0 : 5.2 }, theme, 16)
  if (s.callout) {
    slide.addShape('roundRect', {
      x: 0.65,
      y: 5.65,
      w: 12.0,
      h: 1.05,
      rectRadius: 0.1,
      fill: { color: theme.cardBg },
      line: { color: theme.accent, width: 1 }
    })
    slide.addText(cleanText(s.callout), {
      x: 0.9,
      y: 5.75,
      w: 11.5,
      h: 0.85,
      fontSize: 13.5,
      bold: true,
      color: theme.text,
      fontFace: theme.bodyFont,
      valign: 'middle',
      fit: 'shrink'
    })
  }
}

export interface RichPptxResult {
  buffer: Buffer
  theme: DeckTheme
  slideCount: number
}

/**
 * Builds a designer-grade `.pptx` deck via `pptxgenjs` with domain-matched themes, native
 * editable charts, varied layouts, cover slide, references slide, and Presenter View speaker notes.
 */
export async function buildRichPptxBuffer(
  bp: DeliverableBlueprint,
  opts: { course?: string; themeId?: DeckThemeId } = {}
): Promise<RichPptxResult> {
  const theme = selectDeckTheme(opts.course || bp.subtitle || '', bp.title, opts.themeId)
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE' // 13.33 x 7.5 in (16:9)
  pptx.title = cleanText(bp.title)
  pptx.subject = cleanText(bp.subtitle)
  pptx.author = 'AutoFill Desk'

  const hasRefs = bp.citations && bp.citations.length > 0
  const totalSlides = 1 + bp.slides.length + (hasRefs ? 1 : 0)

  // 1) Cover slide
  const cover = pptx.addSlide()
  cover.background = { color: theme.coverBg }
  cover.addShape('rect', {
    x: 0,
    y: 0,
    w: 0.22,
    h: 7.5,
    fill: { color: theme.accent },
    line: { color: theme.accent, width: 0 }
  })
  cover.addText(cleanText(opts.course || bp.subtitle || 'ACADEMIC PRESENTATION').toUpperCase(), {
    x: 0.95,
    y: 1.9,
    w: 11.2,
    h: 0.4,
    fontSize: 12.5,
    bold: true,
    charSpacing: 2,
    color: theme.coverMuted,
    fontFace: theme.bodyFont
  })
  cover.addText(cleanText(bp.title), {
    x: 0.95,
    y: 2.45,
    w: 11.2,
    h: 2.1,
    fontSize: 40,
    bold: true,
    color: theme.coverText,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  if (bp.subtitle && bp.subtitle !== opts.course) {
    cover.addText(cleanText(bp.subtitle), {
      x: 0.95,
      y: 4.7,
      w: 10.5,
      h: 0.85,
      fontSize: 18,
      color: theme.coverMuted,
      fontFace: theme.bodyFont,
      fit: 'shrink'
    })
  }

  // 2) Content slides
  bp.slides.forEach((s, idx) => {
    renderContentSlide(pptx, s, theme, idx + 2, totalSlides)
  })

  // 3) References slide
  if (hasRefs) {
    const refSlide = pptx.addSlide()
    addSlideHeader(
      refSlide,
      { heading: 'References', kicker: 'SOURCES', bullets: [], speakerNotes: '' },
      theme,
      totalSlides,
      totalSlides
    )
    addBulletsBox(refSlide, bp.citations.slice(0, 12), { x: 0.65, y: 1.5, w: 12.0, h: 5.3 }, theme, 12.5)
  }

  const out = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer
  return {
    buffer: Buffer.isBuffer(out) ? out : Buffer.from(out as Uint8Array),
    theme,
    slideCount: totalSlides
  }
}
