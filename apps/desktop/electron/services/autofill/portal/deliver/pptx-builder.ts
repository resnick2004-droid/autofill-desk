/**
 * Editorial Publication-Grade `.pptx` Deck Builder (`portal/deliver/pptx-builder.ts`) powered by `pptxgenjs`.
 *
 * Anti-AI-Slop Design Architecture:
 *  - ZERO rounded bordered card grids around every bullet list.
 *  - ZERO ALL-CAPS corporate kickers above every headline.
 *  - 7 genuinely distinct editorial slide geometries:
 *      1. Asymmetric Photo/Typographic Cover
 *      2. Full-Bleed Magazine Photo Split (alternating left/right)
 *      3. Economist Data Chart + Insight Split (native editable PowerPoint charts in `ppt/charts/`)
 *      4. Open Horizontal Causal / Mechanism Track (oversized numerals + thin arrow connectors, NO 4-box grid)
 *      5. Editorial Big-Stat Focal Canvas (44pt figures separated by thin hairlines, NO cards)
 *      6. Keynote Statement / Pull-Quote Split (full-bleed color accent zone + open supporting prose)
 *      7. Clean Hairline 2-Column & Borderless Publication Table
 *  - Embeds real Wikimedia Commons photography directly into `ppt/media/` (with graceful offline fallback).
 */
import PptxGenJS from 'pptxgenjs'
import { parseInlineMarkup, runsPlainText } from '../../format/markup'
import { isEvalMode } from '../../eval/eval-mode'
import { hasLlmInterceptor } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'
import { selectDeckTheme, type DeckTheme, type DeckThemeId } from './pptx-themes'
import {
  chartSpecFromTableRows,
  fetchWikimediaFigure,
  inferPhotoQueryForSlide,
  type WikimediaFigure
} from './visual-renderer'

function cleanText(raw: string): string {
  return runsPlainText(parseInlineMarkup(String(raw || '')), { links: true }).trim()
}

/**
 * Strips generic AI "LABEL: Long Subtitle" colon prefixes from slide headings when the left side
 * is just a redundant category label, keeping crisp human headlines.
 */
function cleanSlideHeadline(raw: string): string {
  const cleaned = cleanText(raw)
  const colonIdx = cleaned.indexOf(':')
  if (colonIdx > 2 && colonIdx < 36) {
    const left = cleaned.slice(0, colonIdx).trim()
    const right = cleaned.slice(colonIdx + 1).trim()
    // If the right half is already a complete 4+ word substantive headline, drop the category prefix
    const rightWords = right.split(/\s+/).filter(Boolean).length
    if (rightWords >= 4 && !/^\$?\d/.test(left)) {
      return right
    }
  }
  return cleaned
}

function toRichRuns(
  raw: string,
  baseColor: string,
  fontSize: number,
  fontFace: string
): PptxGenJS.TextProps[] {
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

/** Clean editorial slide header: NO ALL-CAPS corporate kicker, NO top thick banner bar. */
function addEditorialHeader(
  slide: PptxGenJS.Slide,
  heading: string,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number,
  opts?: { x?: number; w?: number; darkCanvas?: boolean }
): void {
  const dark = Boolean(opts?.darkCanvas || theme.darkSlideMode)
  if (!opts?.darkCanvas) {
    slide.background = { color: theme.slideBg }
  }
  const x = opts?.x ?? 0.78
  const w = opts?.w ?? 11.75
  const titleColor = dark ? theme.coverText : theme.text
  const mutedColor = dark ? theme.coverMuted : theme.muted

  // Crisp, confident editorial headline (no ALL-CAPS kicker above it)
  slide.addText(cleanSlideHeadline(heading), {
    x,
    y: 0.48,
    w,
    h: 0.88,
    fontSize: 27,
    bold: true,
    color: titleColor,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })

  // Single refined short accent hairline under headline
  slide.addShape('rect', {
    x,
    y: 1.42,
    w: 0.85,
    h: 0.04,
    fill: { color: theme.accent }
  })

  // Minimal slide number footer
  slide.addText(`${slideNum} / ${totalSlides}`, {
    x: 11.7,
    y: 7.06,
    w: 1.0,
    h: 0.28,
    fontSize: 9.5,
    color: mutedColor,
    fontFace: theme.bodyFont,
    align: 'right'
  })
}

function addCleanPoints(
  slide: PptxGenJS.Slide,
  items: string[],
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme,
  opts?: { fontSize?: number; color?: string; maxItems?: number }
): void {
  const list = items.slice(0, opts?.maxItems ?? 5)
  if (list.length === 0) return
  const color = opts?.color ?? theme.text
  const fontSize = opts?.fontSize ?? 15.5
  const runs: PptxGenJS.TextProps[] = []
  list.forEach((b, idx) => {
    const lineRuns = toRichRuns(b, color, fontSize, theme.bodyFont)
    lineRuns.forEach((lr, rIdx) => {
      runs.push({
        text: lr.text,
        options: {
          ...lr.options,
          ...(rIdx === 0 ? { bullet: { type: 'bullet' }, paraSpaceAfter: 12 } : {}),
          ...(rIdx === lineRuns.length - 1 && idx < list.length - 1 ? { breakLine: true } : {})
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

function renderPhotoSplitSlide(
  slide: PptxGenJS.Slide,
  s: DeliverableSlideSpec,
  photo: WikimediaFigure,
  photoOnRight: boolean,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number
): void {
  slide.background = { color: theme.slideBg }
  const photoW = 5.75
  const photoX = photoOnRight ? 13.33 - photoW : 0
  const textX = photoOnRight ? 0.78 : photoW + 0.72
  const textW = 13.33 - photoW - 1.5

  // Full-bleed edge-to-edge photograph (zero border, zero rounded box)
  slide.addImage({
    data: photo.dataUri!,
    x: photoX,
    y: 0,
    w: photoW,
    h: 7.5,
    sizing: { type: 'cover', w: photoW, h: 7.5 }
  })

  // Subtle photo attribution strip at bottom of image
  slide.addShape('rect', {
    x: photoX,
    y: 7.12,
    w: photoW,
    h: 0.38,
    fill: { color: '000000', transparency: 42 }
  })
  slide.addText(photo.attribution, {
    x: photoX + 0.16,
    y: 7.15,
    w: photoW - 0.32,
    h: 0.3,
    fontSize: 8,
    color: 'F1F5F9',
    fontFace: theme.bodyFont,
    align: photoOnRight ? 'right' : 'left',
    valign: 'middle'
  })

  // Editorial headline + crisp points on the open opposite canvas
  slide.addText(cleanSlideHeadline(s.heading), {
    x: textX,
    y: 0.68,
    w: textW,
    h: 1.15,
    fontSize: 26,
    bold: true,
    color: theme.text,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  slide.addShape('rect', {
    x: textX,
    y: 1.92,
    w: 0.85,
    h: 0.04,
    fill: { color: theme.accent }
  })

  const hasRightCol = Boolean(s.rightColumn && s.rightColumn.length > 0)
  if (s.callout) {
    slide.addText(cleanText(s.callout), {
      x: textX,
      y: 2.15,
      w: textW,
      h: 0.95,
      fontSize: 15.5,
      italic: true,
      color: theme.accent,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    addCleanPoints(slide, s.bullets, { x: textX, y: 3.22, w: textW, h: hasRightCol ? 1.85 : 3.55 }, theme, {
      fontSize: hasRightCol ? 13 : 14.5,
      maxItems: Math.max(4, s.bullets.length)
    })
    if (hasRightCol) {
      if (s.rightHeading) {
        slide.addText(cleanText(s.rightHeading), {
          x: textX,
          y: 5.12,
          w: textW,
          h: 0.32,
          fontSize: 12.5,
          bold: true,
          color: theme.secondary,
          fontFace: theme.headingFont
        })
      }
      addCleanPoints(slide, s.rightColumn!, { x: textX, y: s.rightHeading ? 5.46 : 5.18, w: textW, h: 1.5 }, theme, {
        fontSize: 12.5,
        maxItems: Math.max(4, s.rightColumn!.length)
      })
    }
  } else if (hasRightCol || (s.leftHeading && s.rightHeading && s.bullets.length >= 2)) {
    const splitAt = Math.ceil(s.bullets.length / 2)
    const primaryBullets = hasRightCol ? s.bullets : s.bullets.slice(0, splitAt)
    const secondaryBullets = hasRightCol ? s.rightColumn! : s.bullets.slice(splitAt)
    // Render both primary bullets and secondary column cleanly so zero model-written items are ever dropped
    if (s.leftHeading) {
      slide.addText(cleanText(s.leftHeading), {
        x: textX,
        y: 2.12,
        w: textW,
        h: 0.34,
        fontSize: 13.5,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont
      })
    }
    addCleanPoints(slide, primaryBullets, { x: textX, y: s.leftHeading ? 2.5 : 2.18, w: textW, h: 2.05 }, theme, {
      fontSize: 13.5,
      maxItems: Math.max(4, primaryBullets.length)
    })
    slide.addShape('rect', {
      x: textX,
      y: 4.62,
      w: textW,
      h: 0.015,
      fill: { color: theme.cardBorder },
      line: { color: theme.cardBorder, width: 0 }
    })
    if (s.rightHeading) {
      slide.addText(cleanText(s.rightHeading), {
        x: textX,
        y: 4.74,
        w: textW,
        h: 0.34,
        fontSize: 13.5,
        bold: true,
        color: theme.secondary,
        fontFace: theme.headingFont
      })
    }
    addCleanPoints(slide, secondaryBullets, { x: textX, y: s.rightHeading ? 5.12 : 4.8, w: textW, h: 1.85 }, theme, {
      fontSize: 13.5,
      maxItems: Math.max(4, secondaryBullets.length)
    })
  } else {
    addCleanPoints(slide, s.bullets, { x: textX, y: 2.25, w: textW, h: 4.5 }, theme, {
      fontSize: 15.5,
      maxItems: Math.max(5, s.bullets.length)
    })
  }

  slide.addText(`${slideNum} / ${totalSlides}`, {
    x: photoOnRight ? 0.78 : 11.7,
    y: 7.06,
    w: 1.0,
    h: 0.28,
    fontSize: 9.5,
    color: theme.muted,
    fontFace: theme.bodyFont,
    align: photoOnRight ? 'left' : 'right'
  })
}

function renderContentSlide(
  pptx: PptxGenJS,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number,
  photo?: WikimediaFigure
): void {
  const slide = pptx.addSlide()
  if (s.speakerNotes?.trim()) {
    slide.addNotes(cleanText(s.speakerNotes))
  }

  const layout = s.layout || 'bullets'

  const hasStructuredData =
    Boolean(s.steps && s.steps.length > 0) ||
    Boolean(s.tableRows && s.tableRows.length >= 2) ||
    Boolean(s.metrics && s.metrics.length > 0)

  // 1. Full-Bleed Magazine Photo Split (zero boxes!) — also upgrades empty-structure fallback slides
  if (photo?.dataUri && (layout === 'photo-split' || !hasStructuredData)) {
    renderPhotoSplitSlide(slide, s, photo, slideNum % 2 === 0, theme, slideNum, totalSlides)
    return
  }

  // 2. Keynote Editorial Statement / Pull-Quote Split (full-bleed accent zone + open prose)
  const statementQuote = s.callout || (layout === 'statement' && s.bullets.length >= 2 ? s.bullets[0] : '')
  const statementPoints = s.callout ? s.bullets : layout === 'statement' && s.bullets.length >= 2 ? s.bullets.slice(1) : s.bullets
  if ((layout === 'statement' || layout === 'callout') && statementQuote) {
    slide.background = { color: theme.slideBg }
    // Bold left editorial color column (full-bleed, zero border!)
    slide.addShape('rect', {
      x: 0,
      y: 0,
      w: 5.45,
      h: 7.5,
      fill: { color: theme.coverBg }
    })
    slide.addShape('rect', {
      x: 0.72,
      y: 1.35,
      w: 0.75,
      h: 0.05,
      fill: { color: theme.accent },
      line: { color: theme.accent, width: 0 }
    })
    slide.addText(cleanSlideHeadline(s.heading), {
      x: 0.72,
      y: 1.62,
      w: 4.15,
      h: 1.6,
      fontSize: 24,
      bold: true,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    slide.addText(s.callout ? `“${cleanText(statementQuote)}”` : cleanText(statementQuote), {
      x: 0.72,
      y: 3.35,
      w: 4.15,
      h: 3.1,
      fontSize: 17.5,
      italic: Boolean(s.callout),
      color: theme.coverMuted,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })

    // Right side: open editorial points directly on clean canvas (ZERO boxes!)
    if (s.calloutHeading) {
      slide.addText(cleanText(s.calloutHeading), {
        x: 6.15,
        y: 1.05,
        w: 6.4,
        h: 0.45,
        fontSize: 14,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    addCleanPoints(
      slide,
      statementPoints,
      { x: 6.15, y: s.calloutHeading ? 1.68 : 1.35, w: 6.4, h: 5.1 },
      theme,
      { fontSize: 16.5, maxItems: Math.max(5, statementPoints.length) }
    )
    slide.addText(`${slideNum} / ${totalSlides}`, {
      x: 11.7,
      y: 7.06,
      w: 1.0,
      h: 0.28,
      fontSize: 9.5,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: 'right'
    })
    return
  }

  addEditorialHeader(slide, s.heading, theme, slideNum, totalSlides)
  const topY = 1.82

  // 3. Editorial Big-Stat Canvas (oversized 44pt numerals separated by hairlines — ZERO cards!)
  if (layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const stats = s.metrics.slice(0, 3)
    const colW = 11.75 / stats.length
    stats.forEach((m, idx) => {
      const x = 0.78 + idx * colW
      if (idx > 0) {
        // Thin vertical hairline separator instead of card borders
        slide.addShape('rect', {
          x: x - 0.18,
          y: topY + 0.1,
          w: 0.015,
          h: 2.25,
          fill: { color: theme.cardBorder }
        })
      }
      slide.addText(cleanText(m.value), {
        x: x + 0.05,
        y: topY,
        w: colW - 0.42,
        h: 0.95,
        fontSize: 42,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.05,
        y: topY + 1.02,
        w: colW - 0.42,
        h: 0.48,
        fontSize: 14,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.detail || ''), {
        x: x + 0.05,
        y: topY + 1.54,
        w: colW - 0.42,
        h: 0.78,
        fontSize: 11.5,
        color: theme.muted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    })
    // Thin horizontal rule separating stats from takeaways
    slide.addShape('rect', {
      x: 0.78,
      y: 4.38,
      w: 11.75,
      h: 0.015,
      fill: { color: theme.cardBorder }
    })
    addCleanPoints(slide, s.bullets, { x: 0.78, y: 4.62, w: 11.75, h: 2.15 }, theme, {
      fontSize: 14.5,
      maxItems: 3
    })
    return
  }

  // 4. Open Horizontal Causal / Mechanism Track (ZERO 4-box cards!)
  if ((layout === 'diagram' || layout === 'process') && s.steps && s.steps.length > 0) {
    const steps = s.steps.slice(0, 4)
    const gap = 0.42
    const stepW = (11.75 - gap * (steps.length - 1)) / steps.length

    // Single continuous thin horizontal track line across all stages
    slide.addShape('rect', {
      x: 0.78,
      y: topY + 1.06,
      w: 11.75,
      h: 0.025,
      fill: { color: theme.cardBorder }
    })

    steps.forEach((st, idx) => {
      const x = 0.78 + idx * (stepW + gap)
      // Oversized open typographic step numeral (01, 02, 03...)
      slide.addText(`0${idx + 1}`, {
        x,
        y: topY + 0.08,
        w: 1.2,
        h: 0.82,
        fontSize: 38,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont
      })
      // Accent progress segment on the track
      slide.addShape('rect', {
        x,
        y: topY + 1.04,
        w: 0.65,
        h: 0.06,
        fill: { color: theme.accent },
        line: { color: theme.accent, width: 0 }
      })
      // Subtle directional arrow between stages
      if (idx < steps.length - 1) {
        slide.addText('→', {
          x: x + stepW + 0.04,
          y: topY + 0.3,
          w: gap - 0.08,
          h: 0.5,
          fontSize: 22,
          color: theme.muted,
          align: 'center'
        })
      }
      slide.addText(cleanText(st.stepTitle), {
        x,
        y: topY + 1.32,
        w: stepW,
        h: 0.62,
        fontSize: 16,
        bold: true,
        color: theme.text,
        fontFace: theme.headingFont,
        valign: 'top',
        fit: 'shrink'
      })
      slide.addText(cleanText(st.detail), {
        x,
        y: topY + 2.02,
        w: stepW,
        h: 2.05,
        fontSize: 13.5,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    })

    // Render ALL bullets/callout cleanly below the horizontal track so zero items are ever dropped
    const bottomItems = [
      ...(s.callout ? [s.callout] : []),
      ...s.bullets
    ].filter((t) => String(t || '').trim().length > 0)
    if (bottomItems.length > 0) {
      slide.addShape('rect', {
        x: 0.78,
        y: 5.45,
        w: 11.75,
        h: 0.015,
        fill: { color: theme.cardBorder },
        line: { color: theme.cardBorder, width: 0 }
      })
      if (bottomItems.length === 1) {
        slide.addText(cleanText(bottomItems[0]), {
          x: 0.78,
          y: 5.65,
          w: 11.75,
          h: 1.15,
          fontSize: 14.5,
          italic: true,
          color: theme.text,
          fontFace: theme.bodyFont,
          valign: 'top',
          fit: 'shrink'
        })
      } else {
        addCleanPoints(slide, bottomItems, { x: 0.78, y: 5.58, w: 11.75, h: 1.38 }, theme, {
          fontSize: 12.5,
          maxItems: bottomItems.length
        })
      }
    }
    return
  }

  // 5. Economist Data Chart + Insight Split (or Borderless Horizontal-Rule Table)
  if ((layout === 'chart-split' || layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const chartSpec = chartSpecFromTableRows(s.tableRows)
    if (chartSpec) {
      // Left 6.5": Native editable PowerPoint chart (vector-crisp, editable in Keynote/PowerPoint!)
      const chartData = chartSpec.series.map((ser) => ({
        name: ser.name,
        labels: chartSpec.categories,
        values: ser.data
      }))
      slide.addChart(
        chartSpec.type === 'line' ? pptx.ChartType.line : pptx.ChartType.bar,
        chartData,
        {
          x: 0.72,
          y: topY,
          w: 6.55,
          h: 4.75,
          chartColors: theme.chartPalette,
          showLegend: chartData.length > 1,
          legendPos: 'b',
          catAxisLabelColor: theme.muted,
          valAxisLabelColor: theme.muted,
          valGridLine: { color: theme.cardBorder, size: 0.5 },
          showValue: chartData.length === 1 && chartSpec.categories.length <= 6
        }
      )
      // Vertical hairline divider + right-side concise insights
      slide.addShape('rect', {
        x: 7.52,
        y: topY + 0.1,
        w: 0.015,
        h: 4.55,
        fill: { color: theme.cardBorder },
        line: { color: theme.cardBorder, width: 0 }
      })
      if (s.callout) {
        slide.addText(cleanText(s.callout), {
          x: 7.82,
          y: topY + 0.05,
          w: 4.7,
          h: 1.25,
          fontSize: 16,
          bold: true,
          color: theme.accent,
          fontFace: theme.headingFont,
          valign: 'top',
          fit: 'shrink'
        })
        addCleanPoints(slide, s.bullets, { x: 7.82, y: topY + 1.48, w: 4.7, h: 3.3 }, theme, {
          fontSize: 14,
          maxItems: 4
        })
      } else {
        addCleanPoints(slide, s.bullets, { x: 7.82, y: topY + 0.15, w: 4.7, h: 4.5 }, theme, {
          fontSize: 15,
          maxItems: 4
        })
      }
      return
    }

    // Pure-text publication table: crisp Economist-style horizontal rules (zero outer grid clutter)
    const rows: PptxGenJS.TableRow[] = s.tableRows.slice(0, 6).map((row, rIdx) =>
      row.map((cell) => ({
        text: cleanText(cell),
        options: {
          bold: rIdx === 0,
          color: rIdx === 0 ? theme.accent : theme.text,
          fill: { color: rIdx % 2 === 1 ? theme.cardBg : theme.slideBg },
          fontSize: 13.5,
          fontFace: theme.bodyFont,
          margin: [8, 10, 8, 10] as [number, number, number, number],
          border: [
            { type: 'none' },
            { type: 'none' },
            { type: 'solid', pt: rIdx === 0 ? 1.5 : 0.5, color: rIdx === 0 ? theme.accent : theme.cardBorder },
            { type: 'none' }
          ]
        }
      }))
    )
    slide.addTable(rows, {
      x: 0.78,
      y: topY,
      w: 11.75,
      valign: 'middle'
    })
    if (s.bullets.length > 0) {
      addCleanPoints(slide, s.bullets, { x: 0.78, y: 5.32, w: 11.75, h: 1.62 }, theme, {
        fontSize: 13,
        maxItems: Math.max(4, s.bullets.length)
      })
    }
    return
  }

  // 6. Clean Hairline 2-Column Editorial Split (ZERO boxed cards!) — also handles photo-split fallback with rightColumn
  const hasExplicitRight = Boolean(s.rightColumn && s.rightColumn.length > 0)
  const canAutoSplit = layout === 'two-column' && !hasExplicitRight && s.bullets.length >= 2
  if (hasExplicitRight || canAutoSplit) {
    const splitAt = Math.ceil(s.bullets.length / 2)
    const leftItems = hasExplicitRight ? s.bullets : s.bullets.slice(0, splitAt)
    const rightItems = hasExplicitRight ? s.rightColumn! : s.bullets.slice(splitAt)
    const colW = 5.5
    // Left column
    slide.addText(cleanText(s.leftHeading || 'Core findings'), {
      x: 0.78,
      y: topY,
      w: colW,
      h: 0.42,
      fontSize: 15,
      bold: true,
      color: theme.accent,
      fontFace: theme.headingFont
    })
    slide.addShape('rect', {
      x: 0.78,
      y: topY + 0.48,
      w: colW,
      h: 0.02,
      fill: { color: theme.accent },
      line: { color: theme.accent, width: 0 }
    })
    addCleanPoints(slide, leftItems, { x: 0.78, y: topY + 0.72, w: colW, h: 4.2 }, theme, {
      fontSize: 15,
      maxItems: Math.max(4, leftItems.length)
    })

    // Subtle vertical divider hairline
    slide.addShape('rect', {
      x: 6.62,
      y: topY + 0.1,
      w: 0.015,
      h: 4.65,
      fill: { color: theme.cardBorder }
    })

    // Right column
    slide.addText(cleanText(s.rightHeading || 'Implications'), {
      x: 7.02,
      y: topY,
      w: colW,
      h: 0.42,
      fontSize: 15,
      bold: true,
      color: theme.secondary,
      fontFace: theme.headingFont
    })
    slide.addShape('rect', {
      x: 7.02,
      y: topY + 0.48,
      w: colW,
      h: 0.02,
      fill: { color: theme.secondary }
    })
    addCleanPoints(slide, rightItems, { x: 7.02, y: topY + 0.72, w: colW, h: 4.2 }, theme, {
      fontSize: 15,
      maxItems: Math.max(4, rightItems.length)
    })
    return
  }

  // 7. Open Typographic Bullets Canvas (ZERO rounded white box!)
  addCleanPoints(slide, s.bullets, { x: 0.78, y: topY + 0.1, w: 11.4, h: s.callout ? 3.8 : 4.85 }, theme, {
    fontSize: 17,
    maxItems: 4
  })
  if (s.callout) {
    slide.addShape('rect', {
      x: 0.78,
      y: 5.72,
      w: 0.06,
      h: 0.95,
      fill: { color: theme.accent },
      line: { color: theme.accent, width: 0 }
    })
    slide.addText(cleanText(s.callout), {
      x: 1.04,
      y: 5.72,
      w: 11.3,
      h: 0.95,
      fontSize: 15,
      italic: true,
      color: theme.text,
      fontFace: theme.headingFont,
      valign: 'middle',
      fit: 'shrink'
    })
  }
}

export interface RichPptxBuildResult {
  buffer: Buffer
  theme: DeckTheme
  slideCount: number
  embeddedMediaCount: number
}

/**
 * Builds a complete, editorial 16:9 `.pptx` buffer using `pptxgenjs` with domain + student-varied
 * themes, real embedded Wikimedia photography, native editable charts, open hairline layouts
 * (zero AI boxed-card grids), and Presenter View speaker notes.
 */
export async function buildRichPptxBuffer(
  bp: DeliverableBlueprint,
  opts?: { course?: string; themeId?: DeckThemeId; allowNetworkMedia?: boolean }
): Promise<RichPptxBuildResult> {
  const courseName = opts?.course || bp.subtitle || ''
  const theme = selectDeckTheme(courseName, bp.title, opts?.themeId)
  const allowNetwork =
    opts?.allowNetworkMedia !== undefined
      ? opts.allowNetworkMedia
      : !isEvalMode() && !isMockSolverEnabled() && !hasLlmInterceptor()

  // Fetch up to 3 real freely licensed Wikimedia photos in parallel (cover + up to 2 visual slides)
  const photoBySlideIdx = new Map<number, WikimediaFigure>()
  let coverPhoto: WikimediaFigure | null = null
  const seenUrls = new Set<string>()

  if (allowNetwork) {
    // Sequential/bounded photo fetches so `seenUrls` guarantees unique photos across cover & slides
    const coverQuery = inferPhotoQueryForSlide(bp.slides[0]?.imageQuery, `${bp.title} ${bp.subtitle}`, courseName)
    if (coverQuery) {
      const fig = await fetchWikimediaFigure(coverQuery, undefined, {
        embedBytes: true,
        skipUrls: seenUrls
      })
      if (fig?.dataUri) {
        coverPhoto = fig
        seenUrls.add(fig.imageUrl)
      }
    }

    // Pick up to 3 content slides best suited for full-bleed photo splits (cover + 3 = up to 4 photos):
    // Priority 1: explicit photo-split / imageQuery; Priority 2: fallback plain-bullet/empty-metrics/empty-two-column slides
    const candidateIndices: number[] = []
    const isPhotoEligible = (s: DeliverableSlideSpec): boolean => {
      const hasSteps = Boolean(s.steps && s.steps.length > 0)
      const hasTable = Boolean(s.tableRows && s.tableRows.length >= 2)
      const hasMetrics = Boolean(s.metrics && s.metrics.length > 0)
      return !hasSteps && !hasTable && !hasMetrics
    }
    // Pass 1: explicit photo slides
    bp.slides.forEach((s, idx) => {
      if (candidateIndices.length >= 3) return
      if (s.imageQuery || s.layout === 'photo-split') {
        candidateIndices.push(idx)
      }
    })
    // Pass 2: upgrade non-structured slides (bullets, empty metrics, empty two-column, statement) so decks stay visual
    bp.slides.forEach((s, idx) => {
      if (candidateIndices.length >= 3) return
      if (candidateIndices.includes(idx)) return
      if (isPhotoEligible(s) && !(s.layout === 'two-column' && s.rightColumn && s.rightColumn.length > 0)) {
        candidateIndices.push(idx)
      }
    })
    for (const idx of candidateIndices) {
      const s = bp.slides[idx]
      const q = inferPhotoQueryForSlide(s.imageQuery, s.heading, `${bp.title} ${bp.subtitle}`)
      if (!q) continue
      const fig = await fetchWikimediaFigure(q, undefined, {
        embedBytes: true,
        skipUrls: seenUrls
      })
      if (fig?.dataUri) {
        seenUrls.add(fig.imageUrl)
        photoBySlideIdx.set(idx, fig)
      }
    }
  }

  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'AutoFill Desk'
  pptx.title = cleanText(bp.title)
  pptx.subject = cleanText(bp.subtitle || courseName)

  const hasRefs = bp.citations.length > 0
  const totalSlides = 1 + bp.slides.length + (hasRefs ? 1 : 0)

  // 1. Asymmetric Editorial Cover Slide
  const cover = pptx.addSlide()
  cover.background = { color: theme.coverBg }
  const coverPhotoRef = coverPhoto as WikimediaFigure | null
  if (coverPhotoRef?.dataUri) {
    // 55% full-bleed dark typographic left + 45% full-bleed photograph right
    cover.addImage({
      data: coverPhotoRef.dataUri,
      x: 7.35,
      y: 0,
      w: 5.98,
      h: 7.5,
      sizing: { type: 'cover', w: 5.98, h: 7.5 }
    })
    cover.addShape('rect', {
      x: 7.35,
      y: 7.12,
      w: 5.98,
      h: 0.38,
      fill: { color: '000000', transparency: 45 }
    })
    cover.addText(coverPhotoRef.attribution, {
      x: 7.5,
      y: 7.16,
      w: 5.65,
      h: 0.3,
      fontSize: 8,
      color: 'E2E8F0',
      fontFace: theme.bodyFont,
      align: 'right'
    })
    cover.addShape('rect', {
      x: 0.85,
      y: 1.75,
      w: 0.9,
      h: 0.06,
      fill: { color: theme.accent },
      line: { color: theme.accent, width: 0 }
    })
    cover.addText(cleanSlideHeadline(bp.title), {
      x: 0.85,
      y: 2.05,
      w: 5.9,
      h: 2.55,
      fontSize: 36,
      bold: true,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (bp.subtitle) {
      cover.addText(cleanText(bp.subtitle), {
        x: 0.85,
        y: 4.82,
        w: 5.9,
        h: 0.95,
        fontSize: 16,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    if (courseName && courseName !== bp.subtitle) {
      cover.addText(cleanText(courseName), {
        x: 0.85,
        y: 6.45,
        w: 5.9,
        h: 0.38,
        fontSize: 12,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
  } else {
    // Open editorial typographic cover (zero boxes)
    cover.addShape('rect', {
      x: 0.95,
      y: 1.85,
      w: 1.1,
      h: 0.06,
      fill: { color: theme.accent },
      line: { color: theme.accent, width: 0 }
    })
    cover.addText(cleanSlideHeadline(bp.title), {
      x: 0.95,
      y: 2.18,
      w: 10.6,
      h: 2.35,
      fontSize: 42,
      bold: true,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (bp.subtitle) {
      cover.addText(cleanText(bp.subtitle), {
        x: 0.95,
        y: 4.75,
        w: 9.8,
        h: 0.88,
        fontSize: 18,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    if (courseName && courseName !== bp.subtitle) {
      cover.addText(cleanText(courseName), {
        x: 0.95,
        y: 6.45,
        w: 8.5,
        h: 0.38,
        fontSize: 12.5,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
  }

  // 2. Content Slides
  bp.slides.forEach((s, idx) => {
    renderContentSlide(pptx, s, theme, idx + 2, totalSlides, photoBySlideIdx.get(idx))
  })

  // 3. References Slide (clean open typography, zero boxes)
  if (hasRefs) {
    const refSlide = pptx.addSlide()
    addEditorialHeader(refSlide, 'References', theme, totalSlides, totalSlides)
    const runs: PptxGenJS.TextProps[] = bp.citations.slice(0, 10).map((c, idx) => ({
      text: cleanText(c),
      options: {
        fontSize: 12.5,
        color: theme.text,
        fontFace: theme.bodyFont,
        paraSpaceAfter: 9,
        ...(idx < Math.min(10, bp.citations.length) - 1 ? { breakLine: true } : {})
      }
    }))
    refSlide.addText(runs, {
      x: 0.78,
      y: 1.85,
      w: 11.75,
      h: 5.0,
      valign: 'top',
      fit: 'shrink'
    })
  }

  const out = await pptx.write({ outputType: 'nodebuffer' })
  const buffer = Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer)
  const embeddedMediaCount = (coverPhotoRef?.dataUri ? 1 : 0) + photoBySlideIdx.size
  return { buffer, theme, slideCount: totalSlides, embeddedMediaCount }
}
