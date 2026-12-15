/**
 * Next-Gen Executive `.pptx` Deck Builder (`portal/deliver/pptx-builder.ts`) powered by `pptxgenjs`.
 *
 * Design Architecture (calibrated to publication / Keynote executive craft):
 *  - 10 genuinely distinct visual themes (`pptx-themes.ts`) with 4 cover geometries and 3 surface
 *    styles (`tonal-cards`, `hairline-open`, `accent-rail`) so classmates never get cloned decks.
 *  - 10 purpose-built slide compositions:
 *      1. Varied Editorial Cover (4 distinct cover architectures)
 *      2. Numbered Agenda Roadmap (`roadmap`)
 *      3. Chronological Milestone Timeline (`timeline`)
 *      4. Multi-Model Comparison Matrix (`comparison`)
 *      5. Keynote-Safe Vector Bar Chart + Insight Split (`chart-split`) — renders identically in
 *         Apple Keynote, Microsoft PowerPoint, and Google Slides
 *      6. Big-Stat KPI Focal Canvas (`metrics`)
 *      7. Horizontal Causal / Mechanism Chain (`diagram` / `process`)
 *      8. Balanced Two-Column Contrast (`two-column`)
 *      9. Full-Bleed Verified Photography Split (`photo-split`, strictly gated to explicit relevant queries)
 *     10. Keynote Pull-Quote Statement (`statement`) & Icon-Paired Structured Strips (`bullets`)
 *  - Bundled offline crisp PNG vector icons (`icon-library.ts`) tinted to the active theme — zero
 *    native binaries, zero off-topic random stock photos.
 */
import PptxGenJS from 'pptxgenjs'
import { parseInlineMarkup, runsPlainText } from '../../format/markup'
import { isEvalMode } from '../../eval/eval-mode'
import { hasLlmInterceptor } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'
import { renderIconPngDataUri, resolveSlideIcon } from './icon-library'
import { selectDeckTheme, type DeckTheme, type DeckThemeId } from './pptx-themes'
import {
  chartSpecFromTableRows,
  fetchWikimediaFigure,
  type AcademicChartSpec,
  type WikimediaFigure
} from './visual-renderer'

function cleanText(raw: string): string {
  return runsPlainText(parseInlineMarkup(String(raw || '')), { links: true }).trim()
}

/** Strips redundant generic "LABEL: Long Subtitle" colon prefixes when the right half stands alone. */
export function cleanSlideHeadline(raw: string): string {
  const cleaned = cleanText(raw)
  const colonIdx = cleaned.indexOf(':')
  if (colonIdx > 2 && colonIdx < 36) {
    const left = cleaned.slice(0, colonIdx).trim()
    const right = cleaned.slice(colonIdx + 1).trim()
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

/** Draws a surface panel adapted to the active theme's `surfaceStyle` (never heavy black-bordered boxes). */
function addThemeSurface(
  slide: PptxGenJS.Slide,
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme,
  opts?: { highlighted?: boolean; accentColor?: string; radius?: number }
): void {
  const accent = opts?.accentColor || theme.accent
  if (theme.surfaceStyle === 'tonal-cards' || opts?.highlighted) {
    slide.addShape('roundRect', {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      rectRadius: opts?.radius ?? 0.08,
      fill: { color: opts?.highlighted ? theme.accentSoft : theme.cardBg },
      line: { type: 'none' }
    })
    if (opts?.highlighted) {
      slide.addShape('rect', {
        x: box.x + 0.08,
        y: box.y,
        w: box.w - 0.16,
        h: 0.06,
        fill: { color: accent },
        line: { type: 'none' }
      })
    }
  } else if (theme.surfaceStyle === 'accent-rail') {
    slide.addShape('rect', {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      fill: { color: theme.cardBg },
      line: { type: 'none' }
    })
    slide.addShape('rect', {
      x: box.x,
      y: box.y,
      w: 0.06,
      h: box.h,
      fill: { color: accent },
      line: { type: 'none' }
    })
  } else {
    // hairline-open: crisp top rule + transparent canvas
    slide.addShape('rect', {
      x: box.x,
      y: box.y,
      w: box.w,
      h: 0.025,
      fill: { color: accent },
      line: { type: 'none' }
    })
  }
}

/** Clean executive slide header with optional contextual section eyebrow + crisp vector icon badge. */
function addEditorialHeader(
  slide: PptxGenJS.Slide,
  heading: string,
  theme: DeckTheme,
  slideNum: number,
  totalSlides: number,
  opts?: { x?: number; w?: number; darkCanvas?: boolean; sectionLabel?: string; iconName?: string }
): void {
  const dark = Boolean(opts?.darkCanvas || theme.darkSlideMode)
  if (!opts?.darkCanvas) {
    slide.background = { color: theme.slideBg }
  }
  const x = opts?.x ?? 0.72
  const w = opts?.w ?? 10.95
  const titleColor = dark ? theme.coverText : theme.text
  const mutedColor = dark ? theme.coverMuted : theme.muted
  const hasEyebrow = Boolean(opts?.sectionLabel?.trim())

  if (hasEyebrow) {
    slide.addText(cleanText(opts!.sectionLabel!), {
      x,
      y: 0.32,
      w,
      h: 0.28,
      fontSize: 10,
      bold: true,
      color: theme.accent,
      fontFace: theme.bodyFont,
      valign: 'middle'
    })
  }

  slide.addText(cleanSlideHeadline(heading), {
    x,
    y: hasEyebrow ? 0.62 : 0.44,
    w,
    h: 0.76,
    fontSize: 25.5,
    bold: true,
    color: titleColor,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })

  // Crisp domain-matched icon badge in the upper-right margin
  if (opts?.iconName !== 'none') {
    const icon = resolveSlideIcon(opts?.iconName, `${opts?.sectionLabel || ''} ${heading}`)
    const iconUri = renderIconPngDataUri(icon, theme.accent, theme.accentSoft)
    slide.addImage({
      data: iconUri,
      x: 11.96,
      y: 0.42,
      w: 0.62,
      h: 0.62
    })
  }

  // Subtle full-width editorial divider with short accent bar
  const ruleY = hasEyebrow ? 1.44 : 1.32
  slide.addShape('rect', {
    x,
    y: ruleY,
    w: 11.86,
    h: 0.015,
    fill: { color: theme.cardBorder },
    line: { type: 'none' }
  })
  slide.addShape('rect', {
    x,
    y: ruleY - 0.012,
    w: 1.05,
    h: 0.04,
    fill: { color: theme.accent },
    line: { type: 'none' }
  })

  // Minimal slide number footer
  slide.addText(`${slideNum} / ${totalSlides}`, {
    x: 11.65,
    y: 7.08,
    w: 0.96,
    h: 0.26,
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
  const list = items.slice(0, opts?.maxItems ?? Math.max(6, items.length))
  if (list.length === 0) return
  const color = opts?.color ?? theme.text
  const fontSize = opts?.fontSize ?? 14.5
  const runs: PptxGenJS.TextProps[] = []
  list.forEach((b, idx) => {
    const lineRuns = toRichRuns(b, color, fontSize, theme.bodyFont)
    lineRuns.forEach((lr, rIdx) => {
      runs.push({
        text: lr.text,
        options: {
          ...lr.options,
          ...(rIdx === 0 ? { bullet: { type: 'bullet' }, paraSpaceAfter: 9 } : {}),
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

/**
 * Renders a crisp horizontal vector bar/range chart directly with native PowerPoint shapes.
 * Looks 100% identical in Apple Keynote, Microsoft PowerPoint, and Google Slides (avoiding
 * Keynote's broken OOXML `<c:chart>` rendering).
 */
function renderKeynoteSafeBarChart(
  slide: PptxGenJS.Slide,
  spec: AcademicChartSpec,
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme
): void {
  const cats = spec.categories
  const series = spec.series.slice(0, 2)
  if (cats.length === 0 || series.length === 0) return

  const allVals = series.flatMap((s) => s.data.map((v) => Math.max(0, v)))
  const rawMax = Math.max(1, ...allVals)
  // Round axis max up to a clean human tick (e.g. 6726 -> 8000, 17.5 -> 20)
  const mag = Math.pow(10, Math.floor(Math.log10(rawMax)))
  const step = rawMax / mag <= 2 ? mag * 0.5 : rawMax / mag <= 5 ? mag : mag * 2
  const axisMax = Math.ceil(rawMax / step) * step
  const ticks = 4

  // Background chart panel
  addThemeSurface(slide, box, theme, { radius: 0.08 })

  const labelW = Math.min(2.05, box.w * 0.30)
  const plotX = box.x + labelW + 0.16
  const plotW = box.w - labelW - 0.92
  const legendH = series.length > 1 ? 0.42 : 0.12
  const plotY = box.y + 0.28 + legendH
  const plotH = box.h - 0.82 - legendH

  // Legend row at top of chart
  if (series.length > 1) {
    series.forEach((ser, sIdx) => {
      const lx = plotX + sIdx * 2.35
      const col = theme.chartPalette[sIdx % theme.chartPalette.length]
      slide.addShape('roundRect', {
        x: lx,
        y: box.y + 0.24,
        w: 0.22,
        h: 0.14,
        rectRadius: 0.04,
        fill: { color: col },
        line: { type: 'none' }
      })
      slide.addText(cleanText(ser.name), {
        x: lx + 0.28,
        y: box.y + 0.18,
        w: 2.0,
        h: 0.26,
        fontSize: 10.5,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    })
  } else {
    slide.addText(cleanText(series[0].name), {
      x: plotX,
      y: box.y + 0.12,
      w: plotW,
      h: 0.26,
      fontSize: 10.5,
      bold: true,
      color: theme.muted,
      fontFace: theme.bodyFont
    })
  }

  // Vertical gridlines + X-axis tick labels
  for (let t = 0; t <= ticks; t++) {
    const gx = plotX + (plotW * t) / ticks
    const tickVal = Math.round((axisMax * t) / ticks)
    slide.addShape('rect', {
      x: gx,
      y: plotY,
      w: 0.01,
      h: plotH,
      fill: { color: theme.cardBorder },
      line: { type: 'none' }
    })
    slide.addText(tickVal.toLocaleString('en-US'), {
      x: gx - 0.42,
      y: plotY + plotH + 0.08,
      w: 0.84,
      h: 0.26,
      fontSize: 9,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: 'center'
    })
  }

  // Horizontal bars per category
  const rowSlot = plotH / cats.length
  const barGap = 0.06
  const barH = Math.min(0.34, Math.max(0.16, (rowSlot - 0.22 - barGap * (series.length - 1)) / series.length))

  cats.forEach((cat, cIdx) => {
    const rowY = plotY + cIdx * rowSlot
    const totalBarsH = series.length * barH + (series.length - 1) * barGap
    const barsTop = rowY + (rowSlot - totalBarsH) / 2

    slide.addText(cleanText(cat), {
      x: box.x + 0.14,
      y: rowY + 0.04,
      w: labelW - 0.08,
      h: rowSlot - 0.08,
      fontSize: 11.5,
      bold: true,
      color: theme.text,
      fontFace: theme.bodyFont,
      align: 'right',
      valign: 'middle',
      fit: 'shrink'
    })

    series.forEach((ser, sIdx) => {
      const val = Math.max(0, ser.data[cIdx] ?? 0)
      const bw = Math.max(0.08, (val / axisMax) * plotW)
      const by = barsTop + sIdx * (barH + barGap)
      const col = theme.chartPalette[sIdx % theme.chartPalette.length]
      slide.addShape('roundRect', {
        x: plotX,
        y: by,
        w: bw,
        h: barH,
        rectRadius: 0.04,
        fill: { color: col },
        line: { type: 'none' }
      })
      const formattedVal = Number.isInteger(val) ? val.toLocaleString('en-US') : String(val)
      slide.addText(formattedVal, {
        x: plotX + bw + 0.06,
        y: by - 0.02,
        w: 0.72,
        h: barH + 0.04,
        fontSize: 10,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        valign: 'middle'
      })
    })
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
  const photoW = 5.45
  const photoX = photoOnRight ? 13.33 - photoW : 0
  const textX = photoOnRight ? 0.72 : photoW + 0.65
  const textW = 13.33 - photoW - 1.38

  slide.addImage({
    data: photo.dataUri!,
    x: photoX,
    y: 0,
    w: photoW,
    h: 7.5,
    sizing: { type: 'cover', w: photoW, h: 7.5 }
  })

  slide.addShape('rect', {
    x: photoX,
    y: 7.12,
    w: photoW,
    h: 0.38,
    fill: { color: '000000', transparency: 42 },
    line: { type: 'none' }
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

  const hasEyebrow = Boolean(s.sectionLabel?.trim())
  if (hasEyebrow) {
    slide.addText(cleanText(s.sectionLabel!), {
      x: textX,
      y: 0.42,
      w: textW,
      h: 0.28,
      fontSize: 10,
      bold: true,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
  }

  slide.addText(cleanSlideHeadline(s.heading), {
    x: textX,
    y: hasEyebrow ? 0.74 : 0.56,
    w: textW,
    h: 1.05,
    fontSize: 25,
    bold: true,
    color: theme.text,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  slide.addShape('rect', {
    x: textX,
    y: hasEyebrow ? 1.88 : 1.72,
    w: 0.9,
    h: 0.04,
    fill: { color: theme.accent },
    line: { type: 'none' }
  })

  const bodyStartY = hasEyebrow ? 2.1 : 1.96
  const hasRightCol = Boolean(s.rightColumn && s.rightColumn.length > 0)
  if (s.callout) {
    addThemeSurface(slide, { x: textX, y: bodyStartY, w: textW, h: 1.02 }, theme, { highlighted: true })
    slide.addText(cleanText(s.callout), {
      x: textX + 0.18,
      y: bodyStartY + 0.08,
      w: textW - 0.36,
      h: 0.86,
      fontSize: 14,
      italic: true,
      color: theme.text,
      fontFace: theme.headingFont,
      valign: 'middle',
      fit: 'shrink'
    })
    addCleanPoints(slide, s.bullets, { x: textX, y: bodyStartY + 1.18, w: textW, h: hasRightCol ? 1.8 : 3.55 }, theme, {
      fontSize: hasRightCol ? 12.5 : 14,
      maxItems: Math.max(5, s.bullets.length)
    })
    if (hasRightCol) {
      if (s.rightHeading) {
        slide.addText(cleanText(s.rightHeading), {
          x: textX,
          y: bodyStartY + 3.04,
          w: textW,
          h: 0.3,
          fontSize: 12.5,
          bold: true,
          color: theme.secondary,
          fontFace: theme.headingFont
        })
      }
      addCleanPoints(slide, s.rightColumn!, { x: textX, y: bodyStartY + (s.rightHeading ? 3.36 : 3.08), w: textW, h: 1.5 }, theme, {
        fontSize: 12.5,
        maxItems: Math.max(4, s.rightColumn!.length)
      })
    }
  } else if (hasRightCol || (s.leftHeading && s.rightHeading && s.bullets.length >= 2)) {
    const splitAt = Math.ceil(s.bullets.length / 2)
    const primaryBullets = hasRightCol ? s.bullets : s.bullets.slice(0, splitAt)
    const secondaryBullets = hasRightCol ? s.rightColumn! : s.bullets.slice(splitAt)
    if (s.leftHeading) {
      slide.addText(cleanText(s.leftHeading), {
        x: textX,
        y: bodyStartY,
        w: textW,
        h: 0.32,
        fontSize: 13.5,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont
      })
    }
    addCleanPoints(slide, primaryBullets, { x: textX, y: bodyStartY + (s.leftHeading ? 0.36 : 0.04), w: textW, h: 2.0 }, theme, {
      fontSize: 13.5,
      maxItems: Math.max(5, primaryBullets.length)
    })
    slide.addShape('rect', {
      x: textX,
      y: bodyStartY + 2.45,
      w: textW,
      h: 0.015,
      fill: { color: theme.cardBorder },
      line: { type: 'none' }
    })
    if (s.rightHeading) {
      slide.addText(cleanText(s.rightHeading), {
        x: textX,
        y: bodyStartY + 2.58,
        w: textW,
        h: 0.32,
        fontSize: 13.5,
        bold: true,
        color: theme.secondary,
        fontFace: theme.headingFont
      })
    }
    addCleanPoints(slide, secondaryBullets, { x: textX, y: bodyStartY + (s.rightHeading ? 2.94 : 2.62), w: textW, h: 1.85 }, theme, {
      fontSize: 13.5,
      maxItems: Math.max(5, secondaryBullets.length)
    })
  } else {
    addCleanPoints(slide, s.bullets, { x: textX, y: bodyStartY + 0.08, w: textW, h: 4.65 }, theme, {
      fontSize: 15,
      maxItems: Math.max(6, s.bullets.length)
    })
  }

  slide.addText(`${slideNum} / ${totalSlides}`, {
    x: photoOnRight ? 0.72 : 11.65,
    y: 7.08,
    w: 0.96,
    h: 0.26,
    fontSize: 9.5,
    color: theme.muted,
    fontFace: theme.bodyFont,
    align: photoOnRight ? 'left' : 'right'
  })
}

/** Renders 4 distinct cover architectures so different students never get one identical cover template. */
function renderCoverSlide(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme,
  coverPhoto: WikimediaFigure | null
): void {
  const cover = pptx.addSlide()
  const coverIcon = renderIconPngDataUri(
    resolveSlideIcon(bp.slides[0]?.icon, `${bp.title} ${courseName}`),
    theme.accent,
    theme.accentSoft
  )

  if (coverPhoto?.dataUri) {
    cover.background = { color: theme.coverBg }
    cover.addImage({
      data: coverPhoto.dataUri,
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
      fill: { color: '000000', transparency: 45 },
      line: { type: 'none' }
    })
    cover.addText(coverPhoto.attribution, {
      x: 7.5,
      y: 7.16,
      w: 5.65,
      h: 0.3,
      fontSize: 8,
      color: 'E2E8F0',
      fontFace: theme.bodyFont,
      align: 'right'
    })
    if (courseName) {
      cover.addText(cleanText(courseName).toUpperCase(), {
        x: 0.85,
        y: 1.35,
        w: 5.9,
        h: 0.34,
        fontSize: 11,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    cover.addText(cleanSlideHeadline(bp.title), {
      x: 0.85,
      y: 1.82,
      w: 5.9,
      h: 2.65,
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
        y: 4.72,
        w: 5.9,
        h: 0.95,
        fontSize: 16,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    return
  }

  if (theme.coverStyle === 'full-typographic') {
    // Crisp light Swiss / editorial cover with bold top bar and large serif/sans title
    cover.background = { color: theme.slideBg }
    cover.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.16, fill: { color: theme.accent }, line: { type: 'none' } })
    cover.addImage({ data: coverIcon, x: 0.92, y: 1.05, w: 0.78, h: 0.78 })
    if (courseName) {
      cover.addText(cleanText(courseName).toUpperCase(), {
        x: 1.9,
        y: 1.26,
        w: 9.2,
        h: 0.36,
        fontSize: 11.5,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    cover.addText(cleanSlideHeadline(bp.title), {
      x: 0.92,
      y: 2.15,
      w: 11.2,
      h: 2.45,
      fontSize: 42,
      bold: true,
      color: theme.text,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    cover.addShape('rect', { x: 0.92, y: 4.82, w: 11.4, h: 0.02, fill: { color: theme.cardBorder }, line: { type: 'none' } })
    if (bp.subtitle) {
      cover.addText(cleanText(bp.subtitle), {
        x: 0.92,
        y: 5.08,
        w: 10.6,
        h: 0.9,
        fontSize: 18,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    return
  }

  if (theme.coverStyle === 'split-accent') {
    // Clean split light canvas + deep vertical color panel on the right with icon focal badge
    cover.background = { color: theme.slideBg }
    cover.addShape('rect', { x: 8.85, y: 0, w: 4.48, h: 7.5, fill: { color: theme.coverBg }, line: { type: 'none' } })
    cover.addShape('rect', { x: 8.85, y: 0, w: 0.1, h: 7.5, fill: { color: theme.accent }, line: { type: 'none' } })
    cover.addImage({ data: coverIcon, x: 10.45, y: 3.1, w: 1.28, h: 1.28 })
    if (courseName) {
      cover.addText(cleanText(courseName).toUpperCase(), {
        x: 0.85,
        y: 1.55,
        w: 7.4,
        h: 0.36,
        fontSize: 11,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    cover.addText(cleanSlideHeadline(bp.title), {
      x: 0.85,
      y: 2.05,
      w: 7.55,
      h: 2.55,
      fontSize: 38,
      bold: true,
      color: theme.text,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (bp.subtitle) {
      cover.addText(cleanText(bp.subtitle), {
        x: 0.85,
        y: 4.82,
        w: 7.5,
        h: 0.95,
        fontSize: 17,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    return
  }

  // 'editorial-band' and 'dark-split': rich dark cover with clean accent stripe + icon badge
  cover.background = { color: theme.coverBg }
  cover.addShape('rect', {
    x: 0,
    y: theme.coverStyle === 'dark-split' ? 0 : 6.72,
    w: theme.coverStyle === 'dark-split' ? 0.18 : 13.33,
    h: theme.coverStyle === 'dark-split' ? 7.5 : 0.1,
    fill: { color: theme.accent },
    line: { type: 'none' }
  })
  cover.addImage({ data: coverIcon, x: 11.4, y: 0.82, w: 0.95, h: 0.95 })
  if (courseName) {
    cover.addText(cleanText(courseName).toUpperCase(), {
      x: 0.95,
      y: 1.52,
      w: 9.6,
      h: 0.36,
      fontSize: 11.5,
      bold: true,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
  }
  cover.addText(cleanSlideHeadline(bp.title), {
    x: 0.95,
    y: 2.02,
    w: 10.6,
    h: 2.45,
    fontSize: 40,
    bold: true,
    color: theme.coverText,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  if (bp.subtitle) {
    cover.addText(cleanText(bp.subtitle), {
      x: 0.95,
      y: 4.68,
      w: 10.2,
      h: 0.95,
      fontSize: 18,
      color: theme.coverMuted,
      fontFace: theme.bodyFont,
      valign: 'top',
      fit: 'shrink'
    })
  }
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

  // 1. Full-Bleed Verified Photography Split (ONLY when explicit imageQuery returned a verified photo)
  if (photo?.dataUri) {
    renderPhotoSplitSlide(slide, s, photo, slideNum % 2 === 0, theme, slideNum, totalSlides)
    return
  }

  // 2. Keynote Pull-Quote / Verdict Statement Split
  const statementQuote = s.callout || (layout === 'statement' && s.bullets.length >= 2 ? s.bullets[0] : '')
  const statementPoints = s.callout ? s.bullets : layout === 'statement' && s.bullets.length >= 2 ? s.bullets.slice(1) : s.bullets
  if ((layout === 'statement' || layout === 'callout') && statementQuote) {
    slide.background = { color: theme.slideBg }
    slide.addShape('rect', {
      x: 0,
      y: 0,
      w: 5.35,
      h: 7.5,
      fill: { color: theme.coverBg },
      line: { type: 'none' }
    })
    const stmtIcon = renderIconPngDataUri(
      resolveSlideIcon(s.icon, `${s.sectionLabel || ''} ${s.heading}`),
      theme.accent,
      theme.accentSoft
    )
    slide.addImage({ data: stmtIcon, x: 0.72, y: 0.72, w: 0.66, h: 0.66 })
    if (s.sectionLabel) {
      slide.addText(cleanText(s.sectionLabel), {
        x: 1.54,
        y: 0.88,
        w: 3.4,
        h: 0.34,
        fontSize: 10,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    slide.addText(cleanSlideHeadline(s.heading), {
      x: 0.72,
      y: 1.65,
      w: 4.1,
      h: 1.55,
      fontSize: 24,
      bold: true,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    slide.addText(s.callout ? `“${cleanText(statementQuote)}”` : cleanText(statementQuote), {
      x: 0.72,
      y: 3.32,
      w: 4.1,
      h: 3.25,
      fontSize: 17,
      italic: Boolean(s.callout),
      color: theme.coverMuted,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })

    if (s.calloutHeading) {
      slide.addText(cleanText(s.calloutHeading), {
        x: 6.02,
        y: 0.92,
        w: 6.5,
        h: 0.42,
        fontSize: 14,
        bold: true,
        color: theme.accent,
        fontFace: theme.bodyFont
      })
    }
    // Render right-side supporting points as crisp icon-paired strips
    const listY = s.calloutHeading ? 1.52 : 1.25
    const rowH = Math.min(1.45, Math.max(0.85, 5.1 / Math.max(1, statementPoints.length)))
    statementPoints.forEach((pt, idx) => {
      const y = listY + idx * (rowH + 0.16)
      addThemeSurface(slide, { x: 6.02, y, w: 6.55, h: rowH }, theme, { radius: 0.08 })
      const pIcon = renderIconPngDataUri(resolveSlideIcon(undefined, pt), theme.accent, theme.accentSoft)
      slide.addImage({ data: pIcon, x: 6.2, y: y + (rowH - 0.46) / 2, w: 0.46, h: 0.46 })
      slide.addText(toRichRuns(pt, theme.text, 14.5, theme.bodyFont), {
        x: 6.82,
        y: y + 0.08,
        w: 5.58,
        h: rowH - 0.16,
        valign: 'middle',
        fit: 'shrink'
      })
    })
    slide.addText(`${slideNum} / ${totalSlides}`, {
      x: 11.65,
      y: 7.08,
      w: 0.96,
      h: 0.26,
      fontSize: 9.5,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: 'right'
    })
    return
  }

  addEditorialHeader(slide, s.heading, theme, slideNum, totalSlides, {
    sectionLabel: s.sectionLabel,
    iconName: s.icon
  })
  const topY = s.sectionLabel ? 1.66 : 1.56

  // 3. Numbered Agenda Roadmap (`roadmap`)
  if (layout === 'roadmap' && ((s.steps && s.steps.length > 0) || s.bullets.length > 0)) {
    const rows = s.steps && s.steps.length > 0
      ? s.steps.slice(0, 6)
      : s.bullets.map((b, i) => ({ stepTitle: `Part ${i + 1}`, detail: b }))
    const gap = 0.14
    const rowH = Math.min(0.95, (5.15 - gap * (rows.length - 1)) / rows.length)
    rows.forEach((item, idx) => {
      const y = topY + idx * (rowH + gap)
      addThemeSurface(slide, { x: 0.72, y, w: 11.86, h: rowH }, theme, { radius: 0.08 })
      // Numbered circular pill
      slide.addShape('ellipse', {
        x: 0.94,
        y: y + (rowH - 0.48) / 2,
        w: 0.48,
        h: 0.48,
        fill: { color: theme.accent },
        line: { type: 'none' }
      })
      slide.addText(`${idx + 1}`, {
        x: 0.94,
        y: y + (rowH - 0.48) / 2,
        w: 0.48,
        h: 0.48,
        fontSize: 15,
        bold: true,
        color: 'FFFFFF',
        fontFace: theme.headingFont,
        align: 'center',
        valign: 'middle'
      })
      slide.addText(cleanText(item.stepTitle), {
        x: 1.62,
        y: y + 0.08,
        w: 3.25,
        h: rowH - 0.16,
        fontSize: 15,
        bold: true,
        color: theme.text,
        fontFace: theme.headingFont,
        valign: 'middle',
        fit: 'shrink'
      })
      slide.addText(cleanText(item.detail), {
        x: 5.02,
        y: y + 0.08,
        w: 6.75,
        h: rowH - 0.16,
        fontSize: 13.5,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })
      const rIcon = renderIconPngDataUri(resolveSlideIcon(undefined, `${item.stepTitle} ${item.detail}`), theme.accent, theme.accentSoft)
      slide.addImage({ data: rIcon, x: 11.96, y: y + (rowH - 0.42) / 2, w: 0.42, h: 0.42 })
    })
    return
  }

  // 4. Chronological Milestone Timeline (`timeline`)
  if (layout === 'timeline' && s.steps && s.steps.length > 0) {
    const events = s.steps.slice(0, 6)
    const hasBottom = Boolean(s.callout || s.bullets.length > 0)
    const availH = hasBottom ? 4.15 : 5.2
    const spineX = 2.65
    slide.addShape('rect', {
      x: spineX,
      y: topY + 0.2,
      w: 0.03,
      h: availH - 0.4,
      fill: { color: theme.accent },
      line: { type: 'none' }
    })
    const rowGap = 0.1
    const rowH = Math.min(0.86, (availH - rowGap * (events.length - 1)) / events.length)
    events.forEach((ev, idx) => {
      const y = topY + idx * (rowH + rowGap)
      const dotY = y + rowH / 2 - 0.09
      // Era / date label on the left of the spine
      slide.addText(cleanText(ev.stepTitle), {
        x: 0.72,
        y,
        w: 1.72,
        h: rowH,
        fontSize: 12.5,
        bold: true,
        color: theme.accent,
        fontFace: theme.headingFont,
        align: 'right',
        valign: 'middle',
        fit: 'shrink'
      })
      // Milestone dot on spine
      slide.addShape('ellipse', {
        x: spineX - 0.075,
        y: dotY,
        w: 0.18,
        h: 0.18,
        fill: { color: idx === events.length - 1 ? theme.secondary : theme.accent },
        line: { color: theme.slideBg, width: 1.5 }
      })
      // Event card on right of spine
      addThemeSurface(slide, { x: spineX + 0.28, y, w: 9.65, h: rowH }, theme, { radius: 0.06 })
      slide.addText(cleanText(ev.detail), {
        x: spineX + 0.46,
        y: y + 0.06,
        w: 9.3,
        h: rowH - 0.12,
        fontSize: 13,
        color: theme.text,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })
    })
    if (hasBottom) {
      const bottomItems = [...(s.callout ? [s.callout] : []), ...s.bullets]
      addThemeSurface(slide, { x: 0.72, y: 5.9, w: 11.86, h: 1.02 }, theme, { highlighted: true })
      addCleanPoints(slide, bottomItems, { x: 0.92, y: 5.98, w: 11.46, h: 0.86 }, theme, {
        fontSize: 12.5,
        maxItems: bottomItems.length
      })
    }
    return
  }

  // 5. Multi-Model / Framework Comparison Matrix (`comparison`)
  if (layout === 'comparison' && s.steps && s.steps.length >= 2) {
    const cols = s.steps.slice(0, 4)
    const gap = 0.24
    const colW = (11.86 - gap * (cols.length - 1)) / cols.length
    const hasBottom = Boolean(s.callout || s.bullets.length > 0)
    const cardH = hasBottom ? 3.72 : 4.95
    // Highlight the column that best matches the slide headline or mentions "our" / "we"
    const headLow = s.heading.toLowerCase()
    let highlightIdx = cols.findIndex(
      (c) => headLow.includes(c.stepTitle.toLowerCase()) || /\b(our|we compete|our firm|our business|chosen)\b/i.test(c.detail)
    )
    if (highlightIdx < 0 && cols.length >= 2) highlightIdx = 1

    cols.forEach((c, idx) => {
      const x = 0.72 + idx * (colW + gap)
      const isHi = idx === highlightIdx
      addThemeSurface(slide, { x, y: topY, w: colW, h: cardH }, theme, {
        highlighted: isHi,
        accentColor: isHi ? theme.accent : theme.secondary
      })
      const cIcon = renderIconPngDataUri(
        resolveSlideIcon(undefined, `${c.stepTitle} ${c.detail}`),
        isHi ? theme.accent : theme.muted,
        isHi ? theme.slideBg : theme.accentSoft
      )
      slide.addImage({ data: cIcon, x: x + 0.22, y: topY + 0.24, w: 0.48, h: 0.48 })
      slide.addText(cleanText(c.stepTitle), {
        x: x + 0.22,
        y: topY + 0.84,
        w: colW - 0.44,
        h: 0.62,
        fontSize: 15.5,
        bold: true,
        color: isHi ? theme.accent : theme.text,
        fontFace: theme.headingFont,
        valign: 'top',
        fit: 'shrink'
      })
      slide.addShape('rect', {
        x: x + 0.22,
        y: topY + 1.52,
        w: colW - 0.44,
        h: 0.015,
        fill: { color: isHi ? theme.accent : theme.cardBorder },
        line: { type: 'none' }
      })
      slide.addText(cleanText(c.detail), {
        x: x + 0.22,
        y: topY + 1.66,
        w: colW - 0.44,
        h: cardH - 1.84,
        fontSize: 13,
        color: theme.text,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    })
    if (hasBottom) {
      const bottomItems = [...(s.callout ? [s.callout] : []), ...s.bullets]
      addCleanPoints(slide, bottomItems, { x: 0.72, y: topY + cardH + 0.22, w: 11.86, h: 1.25 }, theme, {
        fontSize: 13,
        maxItems: bottomItems.length
      })
    }
    return
  }

  // 6. Big-Stat KPI Focal Canvas (`metrics`) — fixes 4th-bullet cap so 0 items are ever dropped!
  if (layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const stats = s.metrics.slice(0, 3)
    const gap = 0.28
    const colW = (11.86 - gap * (stats.length - 1)) / stats.length
    stats.forEach((m, idx) => {
      const x = 0.72 + idx * (colW + gap)
      addThemeSurface(slide, { x, y: topY, w: colW, h: 2.38 }, theme, {
        highlighted: idx === 0,
        accentColor: idx === 0 ? theme.accent : theme.secondary
      })
      const mIcon = renderIconPngDataUri(
        resolveSlideIcon(undefined, `${m.value} ${m.label}`),
        idx === 0 ? theme.accent : theme.secondary,
        theme.slideBg
      )
      slide.addImage({ data: mIcon, x: x + colW - 0.66, y: topY + 0.2, w: 0.46, h: 0.46 })
      slide.addText(cleanText(m.value), {
        x: x + 0.22,
        y: topY + 0.16,
        w: colW - 0.96,
        h: 0.88,
        fontSize: 38,
        bold: true,
        color: idx === 0 ? theme.accent : theme.secondary,
        fontFace: theme.headingFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.22,
        y: topY + 1.08,
        w: colW - 0.44,
        h: 0.54,
        fontSize: 13.5,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.22,
          y: topY + 1.66,
          w: colW - 0.44,
          h: 0.56,
          fontSize: 11,
          color: theme.muted,
          fontFace: theme.bodyFont,
          fit: 'shrink'
        })
      }
    })

    if (s.bullets.length > 0) {
      addCleanPoints(slide, s.bullets, { x: 0.72, y: topY + 2.64, w: 11.86, h: 2.5 }, theme, {
        fontSize: 14,
        maxItems: Math.max(6, s.bullets.length)
      })
    }
    return
  }

  // 7. Horizontal Causal / Mechanism Chain (`diagram` / `process`)
  if ((layout === 'diagram' || layout === 'process') && s.steps && s.steps.length > 0) {
    const steps = s.steps.slice(0, 4)
    const gap = 0.36
    const stepW = (11.86 - gap * (steps.length - 1)) / steps.length
    const hasBottom = Boolean(s.callout || s.bullets.length > 0)
    const cardH = hasBottom ? 3.52 : 4.85

    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (stepW + gap)
      addThemeSurface(slide, { x, y: topY, w: stepW, h: cardH }, theme, {
        highlighted: idx === steps.length - 1,
        accentColor: idx % 2 === 0 ? theme.accent : theme.secondary
      })
      // Step badge + domain icon
      slide.addShape('roundRect', {
        x: x + 0.2,
        y: topY + 0.2,
        w: 0.56,
        h: 0.34,
        rectRadius: 0.06,
        fill: { color: idx % 2 === 0 ? theme.accent : theme.secondary },
        line: { type: 'none' }
      })
      slide.addText(`0${idx + 1}`, {
        x: x + 0.2,
        y: topY + 0.2,
        w: 0.56,
        h: 0.34,
        fontSize: 12,
        bold: true,
        color: 'FFFFFF',
        fontFace: theme.headingFont,
        align: 'center',
        valign: 'middle'
      })
      const sIcon = renderIconPngDataUri(
        resolveSlideIcon(undefined, `${st.stepTitle} ${st.detail}`),
        idx % 2 === 0 ? theme.accent : theme.secondary,
        theme.slideBg
      )
      slide.addImage({ data: sIcon, x: x + stepW - 0.64, y: topY + 0.16, w: 0.44, h: 0.44 })

      if (idx < steps.length - 1) {
        slide.addText('▶', {
          x: x + stepW + 0.02,
          y: topY + cardH / 2 - 0.22,
          w: gap - 0.04,
          h: 0.44,
          fontSize: 16,
          color: theme.accent,
          align: 'center',
          valign: 'middle'
        })
      }
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.2,
        y: topY + 0.72,
        w: stepW - 0.4,
        h: 0.56,
        fontSize: 15.5,
        bold: true,
        color: theme.text,
        fontFace: theme.headingFont,
        valign: 'top',
        fit: 'shrink'
      })
      slide.addText(cleanText(st.detail), {
        x: x + 0.2,
        y: topY + 1.34,
        w: stepW - 0.4,
        h: cardH - 1.52,
        fontSize: 13,
        color: theme.muted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    })

    const bottomItems = [...(s.callout ? [s.callout] : []), ...s.bullets].filter((t) => String(t || '').trim().length > 0)
    if (bottomItems.length > 0) {
      addThemeSurface(slide, { x: 0.72, y: topY + cardH + 0.22, w: 11.86, h: 1.4 }, theme, { radius: 0.06 })
      addCleanPoints(slide, bottomItems, { x: 0.92, y: topY + cardH + 0.3, w: 11.46, h: 1.24 }, theme, {
        fontSize: 12.5,
        maxItems: bottomItems.length
      })
    }
    return
  }

  // 8. Keynote-Safe Vector Bar Chart + Insight Split (or Publication Table)
  if ((layout === 'chart-split' || layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const chartSpec = chartSpecFromTableRows(s.tableRows)
    if (chartSpec) {
      // Left 6.85": Keynote-safe vector bar chart (looks identical in Keynote, PowerPoint & Google Slides!)
      renderKeynoteSafeBarChart(slide, chartSpec, { x: 0.72, y: topY, w: 6.85, h: 5.05 }, theme)

      // Right 4.72": structured insight rail
      const rightX = 7.82
      const rightW = 4.76
      if (s.callout) {
        addThemeSurface(slide, { x: rightX, y: topY, w: rightW, h: 1.15 }, theme, { highlighted: true })
        slide.addText(cleanText(s.callout), {
          x: rightX + 0.16,
          y: topY + 0.08,
          w: rightW - 0.32,
          h: 0.99,
          fontSize: 14,
          bold: true,
          color: theme.text,
          fontFace: theme.headingFont,
          valign: 'middle',
          fit: 'shrink'
        })
        addCleanPoints(slide, s.bullets, { x: rightX, y: topY + 1.32, w: rightW, h: 3.72 }, theme, {
          fontSize: 13.5,
          maxItems: Math.max(6, s.bullets.length)
        })
      } else {
        addCleanPoints(slide, s.bullets, { x: rightX, y: topY + 0.08, w: rightW, h: 4.95 }, theme, {
          fontSize: 14,
          maxItems: Math.max(6, s.bullets.length)
        })
      }
      return
    }

    // Pure-text publication table: crisp horizontal rules
    const rows: PptxGenJS.TableRow[] = s.tableRows.slice(0, 6).map((row, rIdx) =>
      row.map((cell) => ({
        text: cleanText(cell),
        options: {
          bold: rIdx === 0,
          color: rIdx === 0 ? theme.accent : theme.text,
          fill: { color: rIdx % 2 === 1 ? theme.cardBg : theme.slideBg },
          fontSize: 13,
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
    slide.addTable(rows, { x: 0.72, y: topY, w: 11.86, valign: 'middle' })
    if (s.bullets.length > 0) {
      addCleanPoints(slide, s.bullets, { x: 0.72, y: 5.25, w: 11.86, h: 1.65 }, theme, {
        fontSize: 13,
        maxItems: Math.max(5, s.bullets.length)
      })
    }
    return
  }

  // 9. Clean Balanced Two-Column Contrast (with surface panels + icon badges)
  const hasExplicitRight = Boolean(s.rightColumn && s.rightColumn.length > 0)
  const canAutoSplit = layout === 'two-column' && !hasExplicitRight && s.bullets.length >= 2
  if (hasExplicitRight || canAutoSplit) {
    const splitAt = Math.ceil(s.bullets.length / 2)
    const leftItems = hasExplicitRight ? s.bullets : s.bullets.slice(0, splitAt)
    const rightItems = hasExplicitRight ? s.rightColumn! : s.bullets.slice(splitAt)
    const colW = 5.75
    const colH = s.callout ? 3.95 : 5.05

    // Left panel
    addThemeSurface(slide, { x: 0.72, y: topY, w: colW, h: colH }, theme, { accentColor: theme.accent })
    const leftIcon = renderIconPngDataUri(resolveSlideIcon(undefined, s.leftHeading || leftItems[0] || ''), theme.accent, theme.accentSoft)
    slide.addImage({ data: leftIcon, x: 0.94, y: topY + 0.2, w: 0.44, h: 0.44 })
    slide.addText(cleanText(s.leftHeading || 'Core findings'), {
      x: 1.5,
      y: topY + 0.22,
      w: colW - 0.96,
      h: 0.4,
      fontSize: 15.5,
      bold: true,
      color: theme.accent,
      fontFace: theme.headingFont,
      valign: 'middle'
    })
    addCleanPoints(slide, leftItems, { x: 0.94, y: topY + 0.8, w: colW - 0.44, h: colH - 0.96 }, theme, {
      fontSize: 14,
      maxItems: Math.max(5, leftItems.length)
    })

    // Right panel
    const rightX = 6.83
    addThemeSurface(slide, { x: rightX, y: topY, w: colW, h: colH }, theme, { accentColor: theme.secondary })
    const rightIcon = renderIconPngDataUri(resolveSlideIcon(undefined, s.rightHeading || rightItems[0] || ''), theme.secondary, theme.accentSoft)
    slide.addImage({ data: rightIcon, x: rightX + 0.22, y: topY + 0.2, w: 0.44, h: 0.44 })
    slide.addText(cleanText(s.rightHeading || 'Implications'), {
      x: rightX + 0.78,
      y: topY + 0.22,
      w: colW - 0.96,
      h: 0.4,
      fontSize: 15.5,
      bold: true,
      color: theme.secondary,
      fontFace: theme.headingFont,
      valign: 'middle'
    })
    addCleanPoints(slide, rightItems, { x: rightX + 0.22, y: topY + 0.8, w: colW - 0.44, h: colH - 0.96 }, theme, {
      fontSize: 14,
      maxItems: Math.max(5, rightItems.length)
    })

    if (s.callout) {
      addThemeSurface(slide, { x: 0.72, y: topY + colH + 0.2, w: 11.86, h: 0.88 }, theme, { highlighted: true })
      slide.addText(cleanText(s.callout), {
        x: 0.94,
        y: topY + colH + 0.26,
        w: 11.42,
        h: 0.76,
        fontSize: 13.5,
        italic: true,
        color: theme.text,
        fontFace: theme.headingFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  // 10. Icon-Paired Structured Editorial Strips (`bullets` — zero bare dot walls!)
  const items = s.bullets.length > 0 ? s.bullets : [s.heading]
  const hasCallout = Boolean(s.callout)
  const listH = hasCallout ? 3.85 : 5.05
  const rowGap = 0.16
  const rowH = Math.min(1.18, Math.max(0.72, (listH - rowGap * (items.length - 1)) / items.length))
  items.forEach((b, idx) => {
    const y = topY + idx * (rowH + rowGap)
    addThemeSurface(slide, { x: 0.72, y, w: 11.86, h: rowH }, theme, {
      accentColor: idx % 2 === 0 ? theme.accent : theme.secondary
    })
    const bIcon = renderIconPngDataUri(
      resolveSlideIcon(undefined, b),
      idx % 2 === 0 ? theme.accent : theme.secondary,
      theme.accentSoft
    )
    slide.addImage({ data: bIcon, x: 0.96, y: y + (rowH - 0.46) / 2, w: 0.46, h: 0.46 })
    slide.addText(toRichRuns(b, theme.text, 15, theme.bodyFont), {
      x: 1.62,
      y: y + 0.08,
      w: 10.72,
      h: rowH - 0.16,
      valign: 'middle',
      fit: 'shrink'
    })
  })
  if (s.callout) {
    addThemeSurface(slide, { x: 0.72, y: topY + listH + 0.2, w: 11.86, h: 0.94 }, theme, { highlighted: true })
    slide.addText(cleanText(s.callout), {
      x: 0.96,
      y: topY + listH + 0.26,
      w: 11.38,
      h: 0.82,
      fontSize: 14,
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
 * Builds a complete, publication-grade 16:9 `.pptx` buffer using `pptxgenjs` with 10 student-varied
 * themes, bundled offline crisp vector PNG icons, Keynote-safe vector bar charts, strictly verified
 * photography (when explicitly requested via `imageQuery`), and Presenter View speaker notes.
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

  // Strict photo policy: ONLY fetch Wikimedia photos when a slide explicitly provides a concrete `imageQuery`
  // (never blindly guess Wikipedia articles for abstract headings — prevents off-topic "Permian Basin" misfires!).
  const photoBySlideIdx = new Map<number, WikimediaFigure>()
  let coverPhoto: WikimediaFigure | null = null
  const seenUrls = new Set<string>()

  if (allowNetwork) {
    const firstQuery = bp.slides.find((s) => s.imageQuery?.trim())?.imageQuery?.trim()
    if (firstQuery) {
      const fig = await fetchWikimediaFigure(firstQuery, undefined, { embedBytes: true, skipUrls: seenUrls })
      if (fig?.dataUri) {
        coverPhoto = fig
        seenUrls.add(fig.imageUrl)
      }
    }
    let contentPhotos = 0
    for (let idx = 0; idx < bp.slides.length && contentPhotos < 3; idx++) {
      const q = bp.slides[idx].imageQuery?.trim()
      if (!q) continue
      const fig = await fetchWikimediaFigure(q, undefined, { embedBytes: true, skipUrls: seenUrls })
      if (fig?.dataUri) {
        seenUrls.add(fig.imageUrl)
        photoBySlideIdx.set(idx, fig)
        contentPhotos += 1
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

  // 1. Cover Slide (4 distinct architectures by theme.coverStyle)
  renderCoverSlide(pptx, bp, courseName, theme, coverPhoto)

  // 2. Content Slides
  bp.slides.forEach((s, idx) => {
    renderContentSlide(pptx, s, theme, idx + 2, totalSlides, photoBySlideIdx.get(idx))
  })

  // 3. References Slide
  if (hasRefs) {
    const refSlide = pptx.addSlide()
    addEditorialHeader(refSlide, 'References', theme, totalSlides, totalSlides, {
      sectionLabel: 'Sources & Citations',
      iconName: 'book'
    })
    const runs: PptxGenJS.TextProps[] = bp.citations.slice(0, 12).map((c, idx) => ({
      text: cleanText(c),
      options: {
        fontSize: 12,
        color: theme.text,
        fontFace: theme.bodyFont,
        paraSpaceAfter: 8,
        ...(idx < Math.min(12, bp.citations.length) - 1 ? { breakLine: true } : {})
      }
    }))
    refSlide.addText(runs, {
      x: 0.72,
      y: 1.72,
      w: 11.86,
      h: 5.15,
      valign: 'top',
      fit: 'shrink'
    })
  }

  const out = await pptx.write({ outputType: 'nodebuffer' })
  const buffer = Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer)
  const embeddedMediaCount = (coverPhoto?.dataUri ? 1 : 0) + photoBySlideIdx.size
  return { buffer, theme, slideCount: totalSlides, embeddedMediaCount }
}
