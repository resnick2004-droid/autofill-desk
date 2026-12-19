/**
 * Next-Gen Executive `.pptx` Deck Builder (`portal/deliver/pptx-builder.ts`) powered by `pptxgenjs`.
 *
 * Calibrated directly against Keynote / publication visual craft:
 *  - 10 curated, harmonious themes (`pptx-themes.ts`) with rich dark anchor panels, soft tinted
 *    cards, crisp white elevated soft-shadow cards, luminous highlights, and editorial typography.
 *  - Bold 128×128 anti-aliased solid white-on-color icon medallions (`icon-library.ts`) — zero
 *    washed-out tiny pastel dots, zero native binaries, zero off-topic random photos.
 *  - 10 high-contrast asymmetric compositions:
 *      1. 4 Executive Covers (`emblem-dark`, `split-dark-hero`, `editorial-serif`, `asymmetric-band`)
 *      2. Vertical Card Roadmap (`roadmap`)
 *      3. Highlighted Multi-Model Comparison (`comparison`)
 *      4. Horizontal Milestone Timeline + Dark Synthesis Bar (`timeline`)
 *      5. Open Keynote-Safe Vector Chart (Range Pill / Grouped Bar) + Dark Takeaway Panel (`chart-split`)
 *      6. Asymmetric Light + Dark Big-Stat Split (`metrics`)
 *      7. Dark Hero Anchor + Horizontal Icon-Medallion Causal Flow (`diagram` / `process`)
 *      8. High-Contrast Light vs. Dark Two-Column (`two-column`)
 *      9. Framed Verified Photo + Editorial Icon Cards (`photo-split`)
 *     10. Dark Verdict Hero (`statement`) & Elevated 2×2 / 3-Col Medallion Cards (`bullets`)
 */
import PptxGenJS from 'pptxgenjs'
import { notesPlainText, parseInlineMarkup, runsPlainText } from '../../format/markup'
import { withNotesParagraphs } from './pptx-notes'
import { isEvalMode } from '../../eval/eval-mode'
import { hasLlmInterceptor } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'
import { renderIconPngDataUri, resolveSlideIcon, type SlideIconName } from './icon-library'
import { selectDeckTheme, type DeckTheme, type DeckThemeId } from './pptx-themes'
import { renderDeckInVisualLanguage } from './slide-languages'
import { injectBlueprintIntoPptxTemplate } from './template-injector'
import type { VisualLanguageId } from '../writing/student-angle'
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

function isSerifFont(fontFace: string): boolean {
  return /^(?:georgia|palatino|baskerville|times|garamond|charter)/i.test(fontFace)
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

type SurfaceVariant = 'tint' | 'white' | 'dark' | 'accent'

/**
 * Draws a modern, borderless Keynote surface with generous rounded corners and gentle diffused
 * shadow — zero heavy bordered boxes, zero neon side-stripe bars.
 */
function addSurface(
  slide: PptxGenJS.Slide,
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme,
  variant: SurfaceVariant = 'tint',
  radius = 0.14
): void {
  const fill =
    variant === 'dark'
      ? theme.darkPanelBg
      : variant === 'accent'
        ? theme.accent
        : variant === 'white'
          ? 'FFFFFF'
          : theme.cardBg

  const shadow: PptxGenJS.ShadowProps | undefined =
    variant === 'dark'
      ? { type: 'outer', blur: 12, offset: 4, angle: 90, color: '000000', opacity: 0.16 }
      : variant === 'accent'
        ? { type: 'outer', blur: 10, offset: 3, angle: 90, color: '000000', opacity: 0.14 }
        : variant === 'white'
          ? { type: 'outer', blur: 10, offset: 3, angle: 90, color: '0F172A', opacity: 0.08 }
          : theme.surfaceStyle === 'elevated-white'
            ? { type: 'outer', blur: 8, offset: 2, angle: 90, color: '0F172A', opacity: 0.06 }
            : { type: 'outer', blur: 6, offset: 2, angle: 90, color: '0F172A', opacity: 0.05 }

  slide.addShape('roundRect', {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rectRadius: radius,
    fill: { color: fill },
    line: { type: 'none' },
    shadow
  })
}

/** Places a crisp 128×128 solid white-on-color circular icon medallion. */
function addIconMedallion(
  slide: PptxGenJS.Slide,
  icon: SlideIconName,
  bgHex: string,
  x: number,
  y: number,
  size: number,
  fgHex = 'FFFFFF'
): void {
  const data = renderIconPngDataUri(icon, fgHex, bgHex)
  slide.addImage({ data, x, y, w: size, h: size })
}

/** Renders crisp, readable bullet points (either on light or dark surfaces). */
function addBulletList(
  slide: PptxGenJS.Slide,
  items: string[],
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme,
  opts?: {
    fontSize?: number
    dark?: boolean
    bulletChar?: string
    paraSpaceAfter?: number
  }
): void {
  const cleanItems = items.map((i) => cleanText(i)).filter(Boolean)
  if (cleanItems.length === 0) return
  const baseSize = opts?.fontSize ?? (cleanItems.length >= 5 ? 12.5 : cleanItems.length === 4 ? 13.5 : 14.5)
  const textColor = opts?.dark ? theme.darkPanelText : theme.text
  const bulletColor = opts?.dark ? theme.highlight : theme.accent
  const rows: PptxGenJS.TextProps[] = []
  cleanItems.forEach((raw, idx) => {
    const bulletChar = opts?.bulletChar ?? '•'
    rows.push({
      text: `${bulletChar}  `,
      options: {
        color: bulletColor,
        fontSize: baseSize,
        bold: true,
        fontFace: theme.bodyFont
      }
    })
    const runs = toRichRuns(raw, textColor, baseSize, theme.bodyFont)
    runs.forEach((r, rIdx) => {
      rows.push({
        text: r.text,
        options: {
          ...r.options,
          breakLine: rIdx === runs.length - 1 && idx < cleanItems.length - 1,
          paraSpaceAfter: opts?.paraSpaceAfter ?? (cleanItems.length >= 4 ? 8 : 11)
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
    lineSpacingMultiple: 1.24,
    fit: 'shrink'
  })
}

/**
 * Clean editorial slide header + subtle left/right footer (no divider-bar clutter, no floating
 * top-right mini-icon noise).
 */
function addSlideChrome(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number
): number {
  slide.background = { color: theme.bg }

  const eyebrow = s.sectionLabel ? cleanText(s.sectionLabel).toUpperCase() : ''
  if (eyebrow) {
    slide.addText(eyebrow, {
      x: 0.72,
      y: 0.38,
      w: 11.8,
      h: 0.28,
      fontSize: 10,
      bold: true,
      charSpacing: 1.6,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
  }

  const headingY = eyebrow ? 0.68 : 0.48
  const serif = isSerifFont(theme.headingFont)
  slide.addText(cleanSlideHeadline(s.heading), {
    x: 0.72,
    y: headingY,
    w: 11.88,
    h: 0.72,
    fontSize: 28,
    bold: !serif,
    color: theme.headingText,
    fontFace: theme.headingFont,
    valign: 'middle',
    fit: 'shrink'
  })

  // Crisp subtle footer: "Deck Title · Course" left, clean slide number right
  const footerLeft =
    courseName && !bp.title.toLowerCase().includes(courseName.toLowerCase())
      ? `${cleanText(bp.title)}  ·  ${cleanText(courseName)}`
      : cleanText(bp.title)
  slide.addText(footerLeft, {
    x: 0.72,
    y: 7.06,
    w: 9.8,
    h: 0.26,
    fontSize: 9.5,
    color: theme.muted,
    fontFace: theme.bodyFont
  })
  slide.addText(String(slideNum), {
    x: 11.65,
    y: 7.06,
    w: 0.96,
    h: 0.26,
    fontSize: 9.5,
    bold: true,
    color: theme.muted,
    fontFace: theme.bodyFont,
    align: 'right'
  })

  return eyebrow ? 1.62 : 1.44
}

/**
 * Formats numbers cleanly for chart ticks and value labels (e.g., 6519 -> "6,519").
 */
function fmtChartNum(v: number): string {
  if (!Number.isFinite(v)) return '0'
  if (Math.abs(v) >= 1000 && Math.abs(v - Math.round(v)) < 1e-6) {
    return Math.round(v).toLocaleString('en-US')
  }
  if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v))
  return String(Number(v.toFixed(2)))
}

/**
 * Keynote-Safe Vector Shape Chart rendered cleanly on the open slide canvas (ZERO heavy gray
 * container box, renders identically in Apple Keynote, Microsoft PowerPoint, and Google Slides):
 *  - Automatically detects low-to-high range datasets (2 series where series[1] >= series[0]) and
 *    renders sleek pill-shaped range bars with start & end labels (inspired by executive Keynote charts).
 *  - Otherwise renders sleek rounded horizontal grouped bars with clean value labels & legend.
 */
function renderKeynoteSafeBarChart(
  slide: PptxGenJS.Slide,
  spec: AcademicChartSpec,
  box: { x: number; y: number; w: number; h: number },
  theme: DeckTheme
): void {
  const categories = spec.categories.slice(0, 6)
  const series = spec.series.slice(0, 3)
  if (categories.length === 0 || series.length === 0) return

  const allVals = series.flatMap((s) => s.data.slice(0, categories.length)).filter((v) => Number.isFinite(v))
  const rawMax = Math.max(1, ...allVals)
  const mag = Math.pow(10, Math.floor(Math.log10(rawMax)))
  const niceStep =
    rawMax / mag <= 2 ? mag / 2 : rawMax / mag <= 4 ? mag : rawMax / mag <= 8 ? mag * 2 : mag * 2.5
  const axisMax = Math.ceil((rawMax * 1.14) / niceStep) * niceStep
  const tickCount = 4

  // Detect Low-to-High range pair (2 series where high >= low for every row)
  const isRangePair =
    series.length === 2 &&
    categories.every((_, i) => (series[1].data[i] ?? 0) >= (series[0].data[i] ?? 0) && (series[0].data[i] ?? 0) > 0)

  // Chart subtitle / legend row at top of open canvas
  if (isRangePair) {
    const titleLine = `${cleanText(series[0].name)}  →  ${cleanText(series[1].name)}`
    slide.addText(titleLine, {
      x: box.x,
      y: box.y,
      w: box.w,
      h: 0.34,
      fontSize: 12.5,
      bold: true,
      color: theme.headingText,
      fontFace: theme.bodyFont
    })
  } else {
    const seriesColors = [theme.secondary, theme.accent, theme.highlight]
    let lx = box.x + 1.85
    series.forEach((ser, sIdx) => {
      const col = seriesColors[sIdx % seriesColors.length]
      slide.addShape('roundRect', {
        x: lx,
        y: box.y + 0.08,
        w: 0.24,
        h: 0.16,
        rectRadius: 0.4,
        fill: { color: col },
        line: { type: 'none' }
      })
      slide.addText(cleanText(ser.name), {
        x: lx + 0.3,
        y: box.y + 0.02,
        w: 2.35,
        h: 0.28,
        fontSize: 10.5,
        bold: true,
        color: theme.text,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
      lx += 2.65
    })
  }

  const labelW = Math.min(2.15, box.w * 0.31)
  const plotX = box.x + labelW + 0.14
  const plotW = box.w - labelW - 0.85
  const plotY = box.y + 0.56
  const plotH = box.h - 1.08

  // Subtle vertical grid hairlines + bottom tick numbers
  for (let t = 0; t <= tickCount; t++) {
    const frac = t / tickCount
    const tx = plotX + plotW * frac
    slide.addShape('rect', {
      x: tx,
      y: plotY,
      w: 0.012,
      h: plotH,
      fill: { color: theme.cardBorder },
      line: { type: 'none' }
    })
    slide.addText(fmtChartNum(axisMax * frac), {
      x: tx - 0.46,
      y: plotY + plotH + 0.1,
      w: 0.92,
      h: 0.26,
      fontSize: 9.5,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: 'center'
    })
  }

  const groupH = plotH / categories.length
  const seriesColors = [theme.secondary, theme.accent, theme.highlight]

  if (isRangePair) {
    // Highlight the category with the highest upper bound in `theme.accent`, others in `theme.secondary`
    let peakIdx = 0
    let peakVal = -Infinity
    categories.forEach((_, idx) => {
      const hi = series[1].data[idx] ?? 0
      if (hi > peakVal) {
        peakVal = hi
        peakIdx = idx
      }
    })
    categories.forEach((cat, cIdx) => {
      const lo = Math.max(0, series[0].data[cIdx] ?? 0)
      const hi = Math.max(lo, series[1].data[cIdx] ?? 0)
      const gy = plotY + cIdx * groupH
      const barH = Math.min(0.46, Math.max(0.28, groupH * 0.38))
      const by = gy + (groupH - barH) / 2
      const xStart = plotX + (lo / axisMax) * plotW
      const xEnd = plotX + (hi / axisMax) * plotW
      const pillW = Math.max(0.32, xEnd - xStart)
      const barColor = cIdx === peakIdx ? theme.accent : theme.secondary

      slide.addText(cleanText(cat), {
        x: box.x,
        y: gy,
        w: labelW,
        h: groupH,
        fontSize: 12.5,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        align: 'left',
        valign: 'middle',
        fit: 'shrink'
      })

      slide.addShape('roundRect', {
        x: xStart,
        y: by,
        w: pillW,
        h: barH,
        rectRadius: 0.5,
        fill: { color: barColor },
        line: { type: 'none' }
      })

      // Low value just left of pill
      slide.addText(fmtChartNum(lo), {
        x: Math.max(plotX - 0.1, xStart - 0.92),
        y: by - 0.02,
        w: 0.84,
        h: barH + 0.04,
        fontSize: 11,
        color: theme.text,
        fontFace: theme.bodyFont,
        align: 'right',
        valign: 'middle'
      })
      // High value just right of pill
      slide.addText(fmtChartNum(hi), {
        x: xStart + pillW + 0.08,
        y: by - 0.02,
        w: 0.88,
        h: barH + 0.04,
        fontSize: 11.5,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        align: 'left',
        valign: 'middle'
      })
    })
  } else {
    const innerPad = Math.min(0.2, groupH * 0.18)
    const barGap = 0.06
    const barH = Math.min(
      0.38,
      Math.max(0.16, (groupH - innerPad * 2 - barGap * (series.length - 1)) / series.length)
    )
    categories.forEach((cat, cIdx) => {
      const gy = plotY + cIdx * groupH
      slide.addText(cleanText(cat), {
        x: box.x,
        y: gy,
        w: labelW,
        h: groupH,
        fontSize: 12,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        align: 'left',
        valign: 'middle',
        fit: 'shrink'
      })

      series.forEach((ser, sIdx) => {
        const val = Math.max(0, ser.data[cIdx] ?? 0)
        const bw = Math.max(0.14, (val / axisMax) * plotW)
        const by = gy + innerPad + sIdx * (barH + barGap)
        const col = seriesColors[sIdx % seriesColors.length]

        slide.addShape('roundRect', {
          x: plotX,
          y: by,
          w: bw,
          h: barH,
          rectRadius: 0.35,
          fill: { color: col },
          line: { type: 'none' }
        })
        slide.addText(fmtChartNum(val), {
          x: plotX + bw + 0.08,
          y: by - 0.02,
          w: 0.88,
          h: barH + 0.04,
          fontSize: 10.5,
          bold: true,
          color: theme.text,
          fontFace: theme.bodyFont,
          valign: 'middle'
        })
      })
    })
  }
}

/** Renders a layered concentric geometric emblem with two floating satellite medallions (like Keynote executive covers). */
function addCoverEmblem(
  slide: PptxGenJS.Slide,
  cx: number,
  cy: number,
  radius: number,
  theme: DeckTheme,
  icons: [SlideIconName, SlideIconName, SlideIconName]
): void {
  // Outer translucent/secondary ring
  slide.addShape('ellipse', {
    x: cx - radius,
    y: cy - radius,
    w: radius * 2,
    h: radius * 2,
    fill: { color: theme.secondary, transparency: 18 },
    line: { type: 'none' }
  })
  // Inner rich medallion disc
  const innerR = radius * 0.72
  slide.addShape('ellipse', {
    x: cx - innerR,
    y: cy - innerR,
    w: innerR * 2,
    h: innerR * 2,
    fill: { color: theme.secondary },
    line: { type: 'none' }
  })
  // Crisp hero white icon centered inside inner disc
  const heroSize = innerR * 1.15
  slide.addImage({
    data: renderIconPngDataUri(icons[0], 'FFFFFF'),
    x: cx - heroSize / 2,
    y: cy - heroSize / 2,
    w: heroSize,
    h: heroSize
  })
  // Top-right floating highlight satellite badge
  const satSize = radius * 0.44
  addIconMedallion(
    slide,
    icons[1],
    theme.highlight,
    cx + radius * 0.56,
    cy - radius * 0.96,
    satSize,
    'FFFFFF'
  )
  // Bottom-left floating accent satellite badge
  addIconMedallion(
    slide,
    icons[2],
    theme.accent,
    cx - radius * 0.96,
    cy + radius * 0.46,
    satSize,
    'FFFFFF'
  )
}

/** Renders 4 genuinely distinct, equally high-craft executive cover architectures. */
function renderCoverSlide(
  pptx: PptxGenJS,
  bp: DeliverableBlueprint,
  courseName: string,
  theme: DeckTheme,
  coverPhoto: WikimediaFigure | null
): void {
  const cover = pptx.addSlide()
  const serif = isSerifFont(theme.headingFont)
  const rawSubtitle = bp.subtitle ? cleanText(bp.subtitle) : ''
  const rawCourse = cleanText(courseName)
  // Never duplicate identical course code as both eyebrow AND big subtitle
  const sameAsCourse =
    rawSubtitle && rawCourse && rawSubtitle.toLowerCase() === rawCourse.toLowerCase()
  const eyebrowText = (rawCourse || 'ACADEMIC PRESENTATION').toUpperCase()
  const subtitleText = sameAsCourse
    ? bp.slides[0]?.heading
      ? cleanSlideHeadline(bp.slides[0].heading)
      : ''
    : rawSubtitle
  const footerMeta = rawCourse || rawSubtitle || ''

  const heroIcon = resolveSlideIcon(bp.slides[0]?.icon, `${bp.title} ${courseName}`)
  const sat1 = resolveSlideIcon(bp.slides[1]?.icon, bp.slides[1]?.heading || 'leaf')
  const sat2 = resolveSlideIcon(bp.slides[2]?.icon, bp.slides[2]?.heading || 'waves')

  if (coverPhoto?.dataUri) {
    cover.background = { color: theme.coverBg }
    cover.addImage({
      data: coverPhoto.dataUri,
      x: 7.45,
      y: 0,
      w: 5.88,
      h: 7.5,
      sizing: { type: 'cover', w: 5.88, h: 7.5 }
    })
    cover.addShape('rect', {
      x: 7.45,
      y: 7.1,
      w: 5.88,
      h: 0.4,
      fill: { color: '000000', transparency: 42 },
      line: { type: 'none' }
    })
    cover.addText(coverPhoto.attribution, {
      x: 7.6,
      y: 7.14,
      w: 5.58,
      h: 0.3,
      fontSize: 8.5,
      color: 'E2E8F0',
      fontFace: theme.bodyFont,
      align: 'right'
    })
    cover.addText(eyebrowText, {
      x: 0.85,
      y: 1.55,
      w: 6.1,
      h: 0.32,
      fontSize: 11,
      bold: true,
      charSpacing: 2.0,
      color: theme.highlight,
      fontFace: theme.bodyFont
    })
    cover.addText(cleanText(bp.title), {
      x: 0.85,
      y: 2.05,
      w: 6.15,
      h: 2.35,
      fontSize: 40,
      bold: !serif,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (subtitleText) {
      cover.addText(subtitleText, {
        x: 0.85,
        y: 4.55,
        w: 6.0,
        h: 1.0,
        fontSize: 17,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
    }
    if (footerMeta) {
      cover.addText(footerMeta, {
        x: 0.85,
        y: 6.15,
        w: 6.0,
        h: 0.36,
        fontSize: 12,
        bold: true,
        color: theme.coverText,
        fontFace: theme.bodyFont
      })
    }
    return
  }

  if (theme.coverStyle === 'split-dark-hero') {
    cover.background = { color: theme.cardBg }
    cover.addShape('rect', {
      x: 0,
      y: 0,
      w: 8.45,
      h: 7.5,
      fill: { color: theme.coverBg },
      line: { type: 'none' }
    })
    cover.addShape('rect', {
      x: 0,
      y: 0,
      w: 8.45,
      h: 0.14,
      fill: { color: theme.accent },
      line: { type: 'none' }
    })
    cover.addText(eyebrowText, {
      x: 0.88,
      y: 1.55,
      w: 6.8,
      h: 0.32,
      fontSize: 11,
      bold: true,
      charSpacing: 2.2,
      color: theme.highlight,
      fontFace: theme.bodyFont
    })
    cover.addText(cleanText(bp.title), {
      x: 0.88,
      y: 2.05,
      w: 6.9,
      h: 2.35,
      fontSize: 42,
      bold: !serif,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (subtitleText) {
      cover.addText(subtitleText, {
        x: 0.88,
        y: 4.55,
        w: 6.7,
        h: 1.0,
        fontSize: 17,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    }
    if (footerMeta) {
      cover.addText(footerMeta, {
        x: 0.88,
        y: 6.15,
        w: 6.7,
        h: 0.34,
        fontSize: 12,
        bold: true,
        color: theme.coverText,
        fontFace: theme.bodyFont
      })
    }
    addCoverEmblem(cover, 10.9, 3.65, 1.65, theme, [heroIcon, sat1, sat2])
    return
  }

  if (theme.coverStyle === 'asymmetric-band') {
    cover.background = { color: theme.bg }
    // Inset rounded dark hero card on the right
    addSurface(cover, { x: 8.15, y: 0.55, w: 4.62, h: 6.4 }, theme, 'dark', 0.18)
    addCoverEmblem(cover, 10.46, 3.75, 1.55, theme, [heroIcon, sat1, sat2])

    cover.addText(eyebrowText, {
      x: 0.85,
      y: 1.55,
      w: 6.8,
      h: 0.34,
      fontSize: 11,
      bold: true,
      charSpacing: 2.2,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
    cover.addText(cleanText(bp.title), {
      x: 0.85,
      y: 2.08,
      w: 6.85,
      h: 2.35,
      fontSize: 42,
      bold: !serif,
      color: theme.headingText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (subtitleText) {
      cover.addText(subtitleText, {
        x: 0.85,
        y: 4.58,
        w: 6.7,
        h: 1.0,
        fontSize: 17,
        color: theme.muted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    }
    if (footerMeta) {
      cover.addShape('rect', {
        x: 0.85,
        y: 5.9,
        w: 1.2,
        h: 0.06,
        fill: { color: theme.accent },
        line: { type: 'none' }
      })
      cover.addText(footerMeta, {
        x: 0.85,
        y: 6.12,
        w: 6.6,
        h: 0.34,
        fontSize: 12,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont
      })
    }
    return
  }

  if (theme.coverStyle === 'editorial-serif') {
    cover.background = { color: theme.coverBg }
    cover.addShape('rect', {
      x: 0,
      y: 0,
      w: 13.33,
      h: 0.16,
      fill: { color: theme.highlight },
      line: { type: 'none' }
    })
    cover.addText(eyebrowText, {
      x: 0.92,
      y: 1.35,
      w: 7.4,
      h: 0.34,
      fontSize: 11.5,
      bold: true,
      charSpacing: 2.4,
      color: theme.highlight,
      fontFace: theme.bodyFont
    })
    cover.addText(cleanText(bp.title), {
      x: 0.92,
      y: 1.88,
      w: 7.5,
      h: 2.55,
      fontSize: 44,
      bold: !serif,
      color: theme.coverText,
      fontFace: theme.headingFont,
      valign: 'top',
      fit: 'shrink'
    })
    if (subtitleText) {
      cover.addText(subtitleText, {
        x: 0.92,
        y: 4.55,
        w: 7.3,
        h: 1.0,
        fontSize: 17.5,
        color: theme.coverMuted,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
    }
    if (footerMeta) {
      cover.addText(footerMeta, {
        x: 0.92,
        y: 6.15,
        w: 7.2,
        h: 0.36,
        fontSize: 12,
        bold: true,
        color: theme.coverText,
        fontFace: theme.bodyFont
      })
    }
    addCoverEmblem(cover, 10.6, 3.65, 1.82, theme, [heroIcon, sat1, sat2])
    return
  }

  // Default: `emblem-dark` — full deep editorial canvas with layered concentric emblem + floating badges
  cover.background = { color: theme.coverBg }
  cover.addText(eyebrowText, {
    x: 0.88,
    y: 1.65,
    w: 7.2,
    h: 0.34,
    fontSize: 11.5,
    bold: true,
    charSpacing: 2.2,
    color: theme.highlight,
    fontFace: theme.bodyFont
  })
  cover.addText(cleanText(bp.title), {
    x: 0.88,
    y: 2.15,
    w: 7.3,
    h: 2.1,
    fontSize: 44,
    bold: !serif,
    color: theme.coverText,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })
  if (subtitleText) {
    cover.addText(subtitleText, {
      x: 0.88,
      y: 4.3,
      w: 7.1,
      h: 1.05,
      fontSize: 17.5,
      color: theme.coverMuted,
      fontFace: theme.bodyFont,
      fit: 'shrink'
    })
  }
  if (footerMeta) {
    cover.addText(footerMeta, {
      x: 0.88,
      y: 5.95,
      w: 7.1,
      h: 0.36,
      fontSize: 12,
      bold: true,
      color: theme.coverText,
      fontFace: theme.bodyFont
    })
  }
  addCoverEmblem(cover, 10.65, 3.6, 1.88, theme, [heroIcon, sat1, sat2])
}

/** Renders a full-bleed verified photograph paired with clean elevated editorial icon cards. */
function renderPhotoSplitSlide(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  _courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  photo: WikimediaFigure,
  slideNum: number
): void {
  slide.background = { color: theme.bg }
  const photoOnRight = theme.darkSide === 'right'
  const photoX = photoOnRight ? 7.38 : 0.0
  const photoW = 5.95
  const textX = photoOnRight ? 0.72 : 6.52
  const textW = 6.18

  // Full-bleed edge-to-edge editorial photograph
  slide.addImage({
    data: photo.dataUri,
    x: photoX,
    y: 0,
    w: photoW,
    h: 7.5,
    sizing: { type: 'cover', w: photoW, h: 7.5 }
  })
  slide.addShape('rect', {
    x: photoX,
    y: 7.08,
    w: photoW,
    h: 0.42,
    fill: { color: '000000', transparency: 42 },
    line: { type: 'none' }
  })
  slide.addText(photo.attribution, {
    x: photoX + 0.18,
    y: 7.12,
    w: photoW - 0.36,
    h: 0.3,
    fontSize: 8.5,
    color: 'F1F5F9',
    fontFace: theme.bodyFont,
    align: photoOnRight ? 'right' : 'left'
  })

  // Header on the text half
  const eyebrow = s.sectionLabel ? cleanText(s.sectionLabel).toUpperCase() : ''
  if (eyebrow) {
    slide.addText(eyebrow, {
      x: textX,
      y: 0.42,
      w: textW,
      h: 0.28,
      fontSize: 10,
      bold: true,
      charSpacing: 1.6,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
  }
  const serif = isSerifFont(theme.headingFont)
  slide.addText(cleanSlideHeadline(s.heading), {
    x: textX,
    y: eyebrow ? 0.72 : 0.48,
    w: textW,
    h: 0.9,
    fontSize: 26,
    bold: !serif,
    color: theme.headingText,
    fontFace: theme.headingFont,
    valign: 'top',
    fit: 'shrink'
  })

  const bodyStartY = eyebrow ? 1.72 : 1.52
  const allPoints = [...s.bullets]
  const rightPoints = (s.rightColumn || []).filter(Boolean)

  if (rightPoints.length > 0) {
    addSurface(slide, { x: textX, y: bodyStartY, w: textW, h: 2.35 }, theme, 'tint', 0.14)
    if (s.leftHeading) {
      slide.addText(cleanText(s.leftHeading), {
        x: textX + 0.24,
        y: bodyStartY + 0.16,
        w: textW - 0.48,
        h: 0.32,
        fontSize: 13.5,
        bold: true,
        color: theme.secondary,
        fontFace: theme.bodyFont
      })
    }
    addBulletList(
      slide,
      allPoints,
      {
        x: textX + 0.24,
        y: bodyStartY + (s.leftHeading ? 0.54 : 0.2),
        w: textW - 0.48,
        h: s.leftHeading ? 1.7 : 2.0
      },
      theme,
      { fontSize: 13 }
    )

    addSurface(slide, { x: textX, y: bodyStartY + 2.55, w: textW, h: 2.45 }, theme, 'dark', 0.14)
    if (s.rightHeading) {
      slide.addText(cleanText(s.rightHeading), {
        x: textX + 0.24,
        y: bodyStartY + 2.71,
        w: textW - 0.48,
        h: 0.32,
        fontSize: 13.5,
        bold: true,
        color: theme.highlight,
        fontFace: theme.bodyFont
      })
    }
    addBulletList(
      slide,
      rightPoints,
      {
        x: textX + 0.24,
        y: bodyStartY + (s.rightHeading ? 3.1 : 2.75),
        w: textW - 0.48,
        h: s.rightHeading ? 1.75 : 2.05
      },
      theme,
      { fontSize: 13, dark: true }
    )
  } else {
    // Render crisp elevated icon cards on the text half (zero bare floating text!)
    const hasCallout = Boolean(s.callout)
    const availH = hasCallout ? 3.85 : 5.0
    const gap = 0.15
    const cardH = Math.min(1.16, Math.max(0.76, (availH - gap * Math.max(0, allPoints.length - 1)) / Math.max(1, allPoints.length)))
    allPoints.forEach((pt, idx) => {
      const y = bodyStartY + idx * (cardH + gap)
      addSurface(slide, { x: textX, y, w: textW, h: cardH }, theme, idx % 2 === 0 ? 'tint' : 'white', 0.12)
      const ic = resolveSlideIcon(undefined, pt)
      addIconMedallion(
        slide,
        ic,
        idx % 2 === 0 ? theme.secondary : theme.accent,
        textX + 0.2,
        y + (cardH - 0.54) / 2,
        0.54
      )
      slide.addText(toRichRuns(pt, theme.text, 13.5, theme.bodyFont), {
        x: textX + 0.9,
        y: y + 0.08,
        w: textW - 1.1,
        h: cardH - 0.16,
        valign: 'middle',
        fit: 'shrink'
      })
    })
    if (s.callout) {
      addSurface(slide, { x: textX, y: bodyStartY + availH + 0.18, w: textW, h: 0.95 }, theme, 'dark', 0.14)
      slide.addText(cleanText(s.callout), {
        x: textX + 0.24,
        y: bodyStartY + availH + 0.24,
        w: textW - 0.48,
        h: 0.82,
        fontSize: 13,
        italic: true,
        color: theme.darkPanelText,
        fontFace: theme.headingFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
  }

  // Subtle footer on the text side
  slide.addText(
    photoOnRight ? `${cleanText(bp.title)}  ·  ${slideNum}` : `${slideNum}  ·  ${cleanText(bp.title)}`,
    {
      x: textX,
      y: 7.06,
      w: textW,
      h: 0.26,
      fontSize: 9.5,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: photoOnRight ? 'left' : 'right'
    }
  )
}

function renderContentSlide(
  slide: PptxGenJS.Slide,
  bp: DeliverableBlueprint,
  courseName: string,
  s: DeliverableSlideSpec,
  theme: DeckTheme,
  slideNum: number,
  slidePhoto: WikimediaFigure | null
): void {
  if (s.speakerNotes) {
    slide.addNotes(notesPlainText(s.speakerNotes))
  }

  // 1. Photo-Split (only when an explicitly requested photo passed strict relevance check)
  if (slidePhoto?.dataUri) {
    renderPhotoSplitSlide(slide, bp, courseName, s, theme, slidePhoto, slideNum)
    return
  }

  const topY = addSlideChrome(slide, bp, courseName, s, theme, slideNum)
  const serif = isSerifFont(theme.headingFont)

  // 2. Statement / Overall Verdict — Rich Dark Verdict Hero + Elevated Evidence Cards
  if (s.layout === 'statement') {
    const darkOnRight = theme.darkSide === 'right'
    const heroX = darkOnRight ? 7.25 : 0.72
    const heroW = 5.35
    const listX = darkOnRight ? 0.72 : 6.38
    const listW = 6.2
    const quoteText = s.callout || s.bullets[0] || s.heading
    const evidencePoints = s.callout ? s.bullets : s.bullets.slice(1)

    addSurface(slide, { x: heroX, y: topY, w: heroW, h: 5.15 }, theme, 'dark', 0.16)
    const stmtIcon = resolveSlideIcon(s.icon, `${s.sectionLabel || ''} ${s.heading}`)
    addIconMedallion(slide, stmtIcon, theme.accent, heroX + 0.36, topY + 0.36, 0.84)
    slide.addText((s.calloutHeading || 'OVERALL VERDICT').toUpperCase(), {
      x: heroX + 0.36,
      y: topY + 1.38,
      w: heroW - 0.72,
      h: 0.3,
      fontSize: 10.5,
      bold: true,
      charSpacing: 1.6,
      color: theme.highlight,
      fontFace: theme.bodyFont
    })
    slide.addText(s.callout ? `“${cleanText(quoteText)}”` : cleanText(quoteText), {
      x: heroX + 0.36,
      y: topY + 1.78,
      w: heroW - 0.72,
      h: 3.05,
      fontSize: 21,
      italic: Boolean(s.callout),
      color: theme.darkPanelText,
      fontFace: theme.headingFont,
      valign: 'top',
      lineSpacingMultiple: 1.28,
      fit: 'shrink'
    })

    const count = Math.max(1, evidencePoints.length)
    const gap = 0.2
    const rowH = Math.min(1.55, Math.max(0.95, (5.15 - gap * (count - 1)) / count))
    evidencePoints.forEach((pt, idx) => {
      const y = topY + idx * (rowH + gap)
      addSurface(slide, { x: listX, y, w: listW, h: rowH }, theme, idx % 2 === 0 ? 'white' : 'tint', 0.14)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, pt),
        idx % 2 === 0 ? theme.secondary : theme.accent,
        listX + 0.24,
        y + (rowH - 0.62) / 2,
        0.62
      )
      slide.addText(toRichRuns(pt, theme.text, 14.5, theme.bodyFont), {
        x: listX + 1.06,
        y: y + 0.1,
        w: listW - 1.3,
        h: rowH - 0.2,
        valign: 'middle',
        fit: 'shrink'
      })
    })
    return
  }

  // 3. Roadmap — Tall Vertical Rounded Tinted Cards with Bold Icon Medallion + Large Number (like malama.002!)
  if (s.layout === 'roadmap' && s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 5)
    const gap = 0.24
    const colW = (11.88 - gap * (steps.length - 1)) / steps.length
    const cardH = s.callout ? 4.25 : 5.05
    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (colW + gap)
      addSurface(slide, { x, y: topY + 0.08, w: colW, h: cardH }, theme, 'tint', 0.14)
      const ic = resolveSlideIcon(undefined, `${st.stepTitle} ${st.detail || ''}`)
      addIconMedallion(slide, ic, theme.accent, x + 0.24, topY + 0.36, 0.78)
      slide.addText(String(idx + 1), {
        x: x + colW - 0.82,
        y: topY + 0.38,
        w: 0.58,
        h: 0.7,
        fontSize: 30,
        bold: !serif,
        color: theme.secondary,
        fontFace: theme.headingFont,
        align: 'right',
        valign: 'middle'
      })
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.24,
        y: topY + 1.42,
        w: colW - 0.48,
        h: 0.78,
        fontSize: steps.length >= 5 ? 15 : 16.5,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.24,
          y: topY + 2.3,
          w: colW - 0.48,
          h: cardH - 2.48,
          fontSize: steps.length >= 5 ? 12.5 : 13.5,
          color: theme.text,
          fontFace: theme.bodyFont,
          valign: 'top',
          lineSpacingMultiple: 1.25,
          fit: 'shrink'
        })
      }
    })
    if (s.callout) {
      addSurface(slide, { x: 0.72, y: topY + cardH + 0.24, w: 11.88, h: 0.76 }, theme, 'dark', 0.14)
      slide.addText(cleanText(s.callout), {
        x: 0.98,
        y: topY + cardH + 0.3,
        w: 11.36,
        h: 0.64,
        fontSize: 13.5,
        color: theme.darkPanelText,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    if (s.bullets.length > 0 && !s.callout) {
      addBulletList(slide, s.bullets, { x: 0.72, y: topY + cardH + 0.18, w: 11.88, h: 0.9 }, theme, { fontSize: 12 })
    }
    return
  }

  // 4. Timeline — Horizontal Milestone Track + Tinted Cards + Dark Bottom Synthesis Bar (like malama.009!)
  if (s.layout === 'timeline' && s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 6)
    const gap = 0.2
    const colW = (11.88 - gap * (steps.length - 1)) / steps.length
    const hasBottomSynthesis = Boolean(s.callout || s.bullets.length > 0)
    const cardH = hasBottomSynthesis ? 3.15 : 4.05
    const trackY = topY + 0.62

    // Clean horizontal track line spanning from dot 1 right across all milestone dots
    const dotSize = 0.34
    const firstDotCenter = 0.72 + 0.12 + dotSize / 2
    const lastDotCenter = 0.72 + (steps.length - 1) * (colW + gap) + 0.12 + dotSize / 2
    slide.addShape('rect', {
      x: firstDotCenter,
      y: trackY,
      w: Math.max(0.5, lastDotCenter - firstDotCenter),
      h: 0.04,
      fill: { color: theme.cardBorder },
      line: { type: 'none' }
    })

    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (colW + gap)
      const isHighlightNode =
        /\b(covid|shock|2020|2025|green fee|shift|crisis)\b/i.test(`${st.stepTitle} ${st.detail || ''}`) ||
        idx === steps.length - 1

      // Bold milestone date/era above track
      slide.addText(cleanText(st.stepTitle), {
        x,
        y: topY + 0.04,
        w: colW,
        h: 0.36,
        fontSize: 13,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })

      // Circular milestone dot on track
      slide.addShape('ellipse', {
        x: x + 0.12,
        y: trackY - dotSize / 2 + 0.02,
        w: dotSize,
        h: dotSize,
        fill: { color: isHighlightNode ? theme.accent : theme.secondary },
        line: { type: 'none' }
      })

      // Soft tinted milestone card below track
      const cardY = trackY + 0.42
      addSurface(slide, { x, y: cardY, w: colW, h: cardH }, theme, 'tint', 0.14)
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.18,
          y: cardY + 0.2,
          w: colW - 0.36,
          h: cardH - 0.38,
          fontSize: steps.length >= 5 ? 11.5 : 13,
          color: theme.text,
          fontFace: theme.bodyFont,
          valign: 'top',
          lineSpacingMultiple: 1.24,
          fit: 'shrink'
        })
      }
    })

    if (hasBottomSynthesis) {
      const barY = trackY + 0.42 + cardH + 0.24
      const barText = s.callout || s.bullets.join(' · ')
      addSurface(slide, { x: 0.72, y: barY, w: 11.88, h: 0.84 }, theme, 'dark', 0.14)
      slide.addText(
        [
          { text: 'Key takeaway:  ', options: { color: theme.highlight, bold: true, fontSize: 13, fontFace: theme.bodyFont } },
          { text: cleanText(barText), options: { color: theme.darkPanelText, fontSize: 13, fontFace: theme.bodyFont } }
        ],
        {
          x: 0.98,
          y: barY + 0.1,
          w: 11.36,
          h: 0.64,
          valign: 'middle',
          fit: 'shrink'
        }
      )
    }
    return
  }

  // 5. Comparison Matrix — Solid Accent Highlighted Option + Soft Tinted Peers + Supporting Strip (like malama.006!)
  if (s.layout === 'comparison' && s.steps && s.steps.length >= 2) {
    const cols = s.steps.slice(0, 4)
    const gap = 0.24
    const colW = (11.88 - gap * (cols.length - 1)) / cols.length
    const hasLowerRow = s.bullets.length > 0 || Boolean(s.callout)
    const topCardH = hasLowerRow ? 2.55 : 4.65

    // Pick which option is highlighted as "ours" (solid accent card with crisp white text!)
    let activeIdx = cols.findIndex((c) => /\((?:us|ours|our\b|target)\)|\bour\s+(?:firm|model|venture|case|choice)\b|monopolistic/i.test(`${c.stepTitle} ${c.detail || ''}`))
    if (activeIdx < 0) activeIdx = Math.min(1, cols.length - 1)

    cols.forEach((st, idx) => {
      const x = 0.72 + idx * (colW + gap)
      const isActive = idx === activeIdx
      addSurface(slide, { x, y: topY + 0.04, w: colW, h: topCardH }, theme, isActive ? 'accent' : 'tint', 0.14)

      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.22,
        y: topY + 0.26,
        w: colW - 0.44,
        h: 0.62,
        fontSize: 16,
        bold: true,
        color: isActive ? 'FFFFFF' : theme.headingText,
        fontFace: theme.bodyFont,
        valign: 'top',
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.22,
          y: topY + 0.96,
          w: colW - 0.44,
          h: topCardH - 1.12,
          fontSize: 13,
          color: isActive ? 'FFFFFF' : theme.text,
          fontFace: theme.bodyFont,
          valign: 'top',
          lineSpacingMultiple: 1.24,
          fit: 'shrink'
        })
      }
    })

    if (s.bullets.length > 0) {
      const bItems = s.bullets.slice(0, 3)
      const bGap = 0.24
      const bW = (11.88 - bGap * (bItems.length - 1)) / bItems.length
      const bY = topY + topCardH + 0.34
      const bH = s.callout ? 1.55 : 2.15
      bItems.forEach((b, idx) => {
        const bx = 0.72 + idx * (bW + bGap)
        addSurface(slide, { x: bx, y: bY, w: bW, h: bH }, theme, 'white', 0.14)
        addIconMedallion(slide, resolveSlideIcon(undefined, b), theme.secondary, bx + 0.22, bY + 0.22, 0.6)
        slide.addText(toRichRuns(b, theme.text, 13, theme.bodyFont), {
          x: bx + 0.22,
          y: bY + 0.94,
          w: bW - 0.44,
          h: bH - 1.08,
          valign: 'top',
          fit: 'shrink'
        })
      })
      if (s.bullets.length > 3) {
        addBulletList(slide, s.bullets.slice(3), { x: 0.72, y: bY + bH + 0.08, w: 11.88, h: 0.55 }, theme, { fontSize: 11.5 })
      }
    }

    if (s.callout) {
      const cY = s.bullets.length > 0 ? topY + topCardH + 2.04 : topY + topCardH + 0.42
      const cH = s.bullets.length > 0 ? 0.72 : 1.75
      addSurface(slide, { x: 0.72, y: cY, w: 11.88, h: cH }, theme, 'dark', 0.14)
      addIconMedallion(slide, resolveSlideIcon(s.icon, s.callout), theme.accent, 0.98, cY + (cH - 0.64) / 2, 0.64)
      slide.addText(cleanText(s.callout), {
        x: 1.84,
        y: cY + 0.12,
        w: 10.48,
        h: cH - 0.24,
        fontSize: s.bullets.length > 0 ? 13 : 16,
        color: theme.darkPanelText,
        fontFace: theme.headingFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  // 6. Chart-Split / Quantitative Table — Open Keynote-Safe Chart + Rich Dark Takeaway Panel (like malama.010!)
  if ((s.layout === 'chart-split' || s.layout === 'table') && s.tableRows && s.tableRows.length >= 2) {
    const chartSpec = chartSpecFromTableRows(s.tableRows)
    const hasBullets = s.bullets.length > 0
    if (chartSpec) {
      const darkOnRight = theme.darkSide === 'right'
      const chartW = hasBullets ? 7.35 : 11.88
      const chartX = hasBullets && !darkOnRight ? 5.25 : 0.72
      const panelX = darkOnRight ? 8.38 : 0.72
      const panelW = 4.22

      renderKeynoteSafeBarChart(
        slide,
        chartSpec,
        { x: chartX, y: topY + 0.08, w: chartW, h: s.callout ? 4.35 : 5.05 },
        theme
      )

      if (hasBullets) {
        addSurface(slide, { x: panelX, y: topY + 0.04, w: panelW, h: 5.08 }, theme, 'dark', 0.16)
        addIconMedallion(
          slide,
          resolveSlideIcon(s.icon, `${s.heading} ${s.bullets[0] || ''}`),
          theme.accent,
          panelX + 0.3,
          topY + 0.34,
          0.78
        )
        slide.addText((s.rightHeading || 'WHAT IT MEANS').toUpperCase(), {
          x: panelX + 0.3,
          y: topY + 1.28,
          w: panelW - 0.6,
          h: 0.32,
          fontSize: 10.5,
          bold: true,
          charSpacing: 1.6,
          color: theme.highlight,
          fontFace: theme.bodyFont
        })
        addBulletList(
          slide,
          s.bullets,
          { x: panelX + 0.3, y: topY + 1.68, w: panelW - 0.6, h: 3.24 },
          theme,
          { fontSize: s.bullets.length >= 4 ? 12.5 : 13.5, dark: true }
        )
      }
      if (s.callout) {
        addSurface(slide, { x: chartX, y: topY + 4.46, w: chartW, h: 0.72 }, theme, 'tint', 0.12)
        slide.addText(cleanText(s.callout), {
          x: chartX + 0.22,
          y: topY + 4.52,
          w: chartW - 0.44,
          h: 0.6,
          fontSize: 12.5,
          italic: true,
          color: theme.text,
          fontFace: theme.headingFont,
          valign: 'middle',
          fit: 'shrink'
        })
      }
      return
    }

    // Non-numeric structured table
    const tableW = hasBullets ? 7.4 : 11.88
    const rows = s.tableRows.slice(0, 7).map((row, rIdx) =>
      row.slice(0, 5).map((cell) => ({
        text: cleanText(cell),
        options: {
          fill: { color: rIdx === 0 ? theme.darkPanelBg : rIdx % 2 === 1 ? 'FFFFFF' : theme.cardBg },
          color: rIdx === 0 ? theme.darkPanelText : theme.text,
          bold: rIdx === 0,
          fontSize: rIdx === 0 ? 12 : 11.5,
          fontFace: theme.bodyFont,
          margin: [6, 8, 6, 8] as [number, number, number, number]
        }
      }))
    )
    slide.addTable(rows, {
      x: 0.72,
      y: topY + 0.08,
      w: tableW,
      border: { pt: 0.5, color: theme.cardBorder },
      autoPage: false
    })
    if (hasBullets) {
      addSurface(slide, { x: 8.38, y: topY + 0.04, w: 4.22, h: 5.05 }, theme, 'dark', 0.16)
      addBulletList(slide, s.bullets, { x: 8.68, y: topY + 0.34, w: 3.62, h: 4.45 }, theme, { fontSize: 13.5, dark: true })
    }
    return
  }

  // 7. Metrics — Asymmetric Light Tinted Context Panel + Rich Dark Big-Stat Panel (like malama.011!)
  if (s.layout === 'metrics' && s.metrics && s.metrics.length > 0) {
    const metrics = s.metrics.slice(0, 4)
    const hasBullets = s.bullets.length > 0

    if (hasBullets) {
      const darkOnRight = theme.darkSide === 'right'
      const lightX = darkOnRight ? 0.72 : 6.84
      const darkX = darkOnRight ? 6.84 : 0.72
      const panelW = 5.76
      const panelH = s.callout ? 4.25 : 5.02

      // Light tinted panel with bold icon medallion + clean bullets
      addSurface(slide, { x: lightX, y: topY + 0.04, w: panelW, h: panelH }, theme, 'tint', 0.16)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, s.bullets[0] || s.heading),
        theme.secondary,
        lightX + 0.32,
        topY + 0.34,
        0.74
      )
      slide.addText(cleanText(s.leftHeading || 'Key drivers & context'), {
        x: lightX + 1.24,
        y: topY + 0.44,
        w: panelW - 1.5,
        h: 0.54,
        fontSize: 17.5,
        bold: true,
        color: theme.headingText,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })
      addBulletList(
        slide,
        s.bullets,
        { x: lightX + 0.32, y: topY + 1.32, w: panelW - 0.64, h: panelH - 1.52 },
        theme,
        { fontSize: s.bullets.length >= 4 ? 13.5 : 14.5 }
      )

      // Rich dark anchor panel with bold accent icon + giant luminous highlight numbers
      addSurface(slide, { x: darkX, y: topY + 0.04, w: panelW, h: panelH }, theme, 'dark', 0.16)
      addIconMedallion(
        slide,
        resolveSlideIcon(s.icon, `${metrics[0]?.value || ''} ${metrics[0]?.label || ''}`),
        theme.accent,
        darkX + 0.32,
        topY + 0.34,
        0.74
      )
      slide.addText(cleanText(s.rightHeading || 'By the numbers'), {
        x: darkX + 1.24,
        y: topY + 0.44,
        w: panelW - 1.5,
        h: 0.54,
        fontSize: 17.5,
        bold: true,
        color: theme.darkPanelText,
        fontFace: theme.bodyFont,
        valign: 'middle',
        fit: 'shrink'
      })

      const rowAvailH = panelH - 1.48
      const rowH = rowAvailH / metrics.length
      metrics.forEach((m, idx) => {
        const my = topY + 1.3 + idx * rowH
        slide.addText(cleanText(m.value), {
          x: darkX + 0.32,
          y: my,
          w: 2.25,
          h: rowH * 0.78,
          fontSize: cleanText(m.value).length > 8 ? 24 : 34,
          bold: !serif,
          color: theme.highlight,
          fontFace: theme.headingFont,
          valign: 'middle',
          fit: 'shrink'
        })
        slide.addText(cleanText(m.label), {
          x: darkX + 2.68,
          y: my + 0.04,
          w: panelW - 2.98,
          h: m.detail ? rowH * 0.48 : rowH * 0.78,
          fontSize: 14,
          bold: true,
          color: theme.darkPanelText,
          fontFace: theme.bodyFont,
          valign: m.detail ? 'bottom' : 'middle',
          fit: 'shrink'
        })
        if (m.detail) {
          slide.addText(cleanText(m.detail), {
            x: darkX + 2.68,
            y: my + rowH * 0.5,
            w: panelW - 2.98,
            h: rowH * 0.36,
            fontSize: 10.5,
            color: theme.darkPanelMuted,
            fontFace: theme.bodyFont,
            valign: 'top',
            fit: 'shrink'
          })
        }
      })

      if (s.callout) {
        addSurface(slide, { x: 0.72, y: topY + panelH + 0.2, w: 11.88, h: 0.72 }, theme, 'white', 0.12)
        slide.addText(cleanText(s.callout), {
          x: 0.96,
          y: topY + panelH + 0.25,
          w: 11.4,
          h: 0.62,
          fontSize: 13,
          italic: true,
          color: theme.text,
          fontFace: theme.headingFont,
          valign: 'middle',
          fit: 'shrink'
        })
      }
      return
    }

    // Metrics-only slide: rich dark KPI cards side-by-side
    const gap = 0.28
    const cardW = (11.88 - gap * (metrics.length - 1)) / metrics.length
    metrics.forEach((m, idx) => {
      const x = 0.72 + idx * (cardW + gap)
      addSurface(slide, { x, y: topY + 0.25, w: cardW, h: 4.1 }, theme, idx === 0 ? 'dark' : 'tint', 0.16)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, `${m.value} ${m.label}`),
        idx === 0 ? theme.accent : theme.secondary,
        x + 0.3,
        topY + 0.56,
        0.74
      )
      slide.addText(cleanText(m.value), {
        x: x + 0.3,
        y: topY + 1.56,
        w: cardW - 0.6,
        h: 1.05,
        fontSize: 40,
        bold: !serif,
        color: idx === 0 ? theme.highlight : theme.accent,
        fontFace: theme.headingFont,
        fit: 'shrink'
      })
      slide.addText(cleanText(m.label), {
        x: x + 0.3,
        y: topY + 2.7,
        w: cardW - 0.6,
        h: 0.7,
        fontSize: 15,
        bold: true,
        color: idx === 0 ? theme.darkPanelText : theme.headingText,
        fontFace: theme.bodyFont,
        fit: 'shrink'
      })
      if (m.detail) {
        slide.addText(cleanText(m.detail), {
          x: x + 0.3,
          y: topY + 3.45,
          w: cardW - 0.6,
          h: 0.68,
          fontSize: 11.5,
          color: idx === 0 ? theme.darkPanelMuted : theme.muted,
          fontFace: theme.bodyFont,
          fit: 'shrink'
        })
      }
    })
    return
  }

  // 8. Diagram / Process Chain — Dark Anchor Step + Horizontal Medallion Flow + Clean Bottom Cards (like malama.014!)
  if ((s.layout === 'process' || s.layout === 'diagram') && s.steps && s.steps.length >= 2) {
    const steps = s.steps.slice(0, 6)
    const hasLower = s.bullets.length > 0 || Boolean(s.callout)
    const useHeroAnchor = steps.length >= 3 && steps.length <= 4

    if (useHeroAnchor) {
      // First step becomes a dramatic Dark Hero Anchor card on the left; remaining steps flow right with solid medallions & chevrons!
      const hero = steps[0]
      const flow = steps.slice(1)
      const heroW = 3.65
      const flowX0 = 0.72 + heroW + 0.36
      const flowAvailW = 11.88 - heroW - 0.36
      const arrowW = 0.34
      const flowCardW = (flowAvailW - arrowW * (flow.length - 1)) / flow.length
      const flowCardH = hasLower ? 2.82 : 4.95

      addSurface(slide, { x: 0.72, y: topY + 0.04, w: heroW, h: 5.05 }, theme, 'dark', 0.16)
      addIconMedallion(slide, resolveSlideIcon(s.icon, hero.stepTitle), theme.accent, 1.04, topY + 0.38, 0.82)
      slide.addText('STEP 1', {
        x: 1.04,
        y: topY + 1.42,
        w: heroW - 0.64,
        h: 0.28,
        fontSize: 10,
        bold: true,
        charSpacing: 1.8,
        color: theme.highlight,
        fontFace: theme.bodyFont
      })
      slide.addText(cleanText(hero.stepTitle), {
        x: 1.04,
        y: topY + 1.74,
        w: heroW - 0.64,
        h: 0.78,
        fontSize: 23,
        bold: !serif,
        color: theme.darkPanelText,
        fontFace: theme.headingFont,
        valign: 'top',
        fit: 'shrink'
      })
      if (hero.detail) {
        slide.addText(cleanText(hero.detail), {
          x: 1.04,
          y: topY + 2.66,
          w: heroW - 0.64,
          h: 2.15,
          fontSize: 14,
          color: theme.darkPanelMuted,
          fontFace: theme.bodyFont,
          lineSpacingMultiple: 1.28,
          fit: 'shrink'
        })
      }

      flow.forEach((st, idx) => {
        const cx = flowX0 + idx * (flowCardW + arrowW)
        const isLast = idx === flow.length - 1
        addSurface(slide, { x: cx, y: topY + 0.04, w: flowCardW, h: flowCardH }, theme, 'tint', 0.14)
        addIconMedallion(
          slide,
          resolveSlideIcon(undefined, `${st.stepTitle} ${st.detail || ''}`),
          isLast ? theme.accent : theme.secondary,
          cx + (flowCardW - 0.78) / 2,
          topY + 0.32,
          0.78
        )
        slide.addText(cleanText(st.stepTitle), {
          x: cx + 0.16,
          y: topY + 1.26,
          w: flowCardW - 0.32,
          h: 0.56,
          fontSize: 14.5,
          bold: true,
          color: theme.headingText,
          fontFace: theme.bodyFont,
          align: 'center',
          valign: 'top',
          fit: 'shrink'
        })
        if (st.detail) {
          slide.addText(cleanText(st.detail), {
            x: cx + 0.18,
            y: topY + 1.84,
            w: flowCardW - 0.36,
            h: flowCardH - 1.98,
            fontSize: 12.5,
            color: theme.text,
            fontFace: theme.bodyFont,
            align: 'center',
            valign: 'top',
            lineSpacingMultiple: 1.22,
            fit: 'shrink'
          })
        }
        if (idx < flow.length - 1) {
          slide.addText('▸', {
            x: cx + flowCardW,
            y: topY + flowCardH / 2 - 0.24,
            w: arrowW,
            h: 0.48,
            fontSize: 22,
            bold: true,
            color: theme.accent,
            align: 'center',
            valign: 'middle'
          })
        }
      })

      if (hasLower) {
        const lowY = topY + flowCardH + 0.26
        const lowH = 5.05 - flowCardH - 0.22
        if (s.bullets.length > 0 && s.callout) {
          const halfW = (flowAvailW - 0.24) / 2
          addSurface(slide, { x: flowX0, y: lowY, w: halfW, h: lowH }, theme, 'white', 0.14)
          addBulletList(slide, s.bullets, { x: flowX0 + 0.22, y: lowY + 0.18, w: halfW - 0.44, h: lowH - 0.32 }, theme, { fontSize: 12.5 })
          addSurface(slide, { x: flowX0 + halfW + 0.24, y: lowY, w: halfW, h: lowH }, theme, 'white', 0.14)
          slide.addText('TAKEAWAY', {
            x: flowX0 + halfW + 0.46,
            y: lowY + 0.18,
            w: halfW - 0.44,
            h: 0.26,
            fontSize: 9.5,
            bold: true,
            charSpacing: 1.5,
            color: theme.accent,
            fontFace: theme.bodyFont
          })
          slide.addText(cleanText(s.callout), {
            x: flowX0 + halfW + 0.46,
            y: lowY + 0.48,
            w: halfW - 0.44,
            h: lowH - 0.62,
            fontSize: 12.5,
            color: theme.text,
            fontFace: theme.bodyFont,
            fit: 'shrink'
          })
        } else if (s.bullets.length > 0) {
          addSurface(slide, { x: flowX0, y: lowY, w: flowAvailW, h: lowH }, theme, 'white', 0.14)
          addBulletList(slide, s.bullets, { x: flowX0 + 0.26, y: lowY + 0.2, w: flowAvailW - 0.52, h: lowH - 0.34 }, theme, { fontSize: 13 })
        } else if (s.callout) {
          addSurface(slide, { x: flowX0, y: lowY, w: flowAvailW, h: lowH }, theme, 'white', 0.14)
          slide.addText(cleanText(s.callout), {
            x: flowX0 + 0.28,
            y: lowY + 0.18,
            w: flowAvailW - 0.56,
            h: lowH - 0.36,
            fontSize: 14,
            italic: true,
            color: theme.headingText,
            fontFace: theme.headingFont,
            valign: 'middle',
            fit: 'shrink'
          })
        }
      }
      return
    }

    // Fallback for 2 or 5-6 steps: uniform medallion flow row
    const arrowW = 0.26
    const cardW = (11.88 - arrowW * (steps.length - 1)) / steps.length
    const cardH = hasLower ? 3.55 : 4.85
    steps.forEach((st, idx) => {
      const x = 0.72 + idx * (cardW + arrowW)
      addSurface(slide, { x, y: topY + 0.08, w: cardW, h: cardH }, theme, idx === steps.length - 1 ? 'dark' : 'tint', 0.14)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, `${st.stepTitle} ${st.detail || ''}`),
        idx === steps.length - 1 ? theme.accent : theme.secondary,
        x + (cardW - 0.68) / 2,
        topY + 0.34,
        0.68
      )
      slide.addText(cleanText(st.stepTitle), {
        x: x + 0.14,
        y: topY + 1.18,
        w: cardW - 0.28,
        h: 0.56,
        fontSize: 14,
        bold: true,
        color: idx === steps.length - 1 ? theme.darkPanelText : theme.headingText,
        fontFace: theme.bodyFont,
        align: 'center',
        fit: 'shrink'
      })
      if (st.detail) {
        slide.addText(cleanText(st.detail), {
          x: x + 0.16,
          y: topY + 1.8,
          w: cardW - 0.32,
          h: cardH - 1.9,
          fontSize: 12,
          color: idx === steps.length - 1 ? theme.darkPanelMuted : theme.text,
          fontFace: theme.bodyFont,
          align: 'center',
          fit: 'shrink'
        })
      }
      if (idx < steps.length - 1) {
        slide.addText('▸', {
          x: x + cardW,
          y: topY + cardH / 2 - 0.22,
          w: arrowW,
          h: 0.44,
          fontSize: 20,
          bold: true,
          color: theme.accent,
          align: 'center',
          valign: 'middle'
        })
      }
    })
    if (hasLower) {
      const lowY = topY + cardH + 0.24
      addSurface(slide, { x: 0.72, y: lowY, w: 11.88, h: 1.1 }, theme, 'white', 0.14)
      if (s.bullets.length > 0) {
        addBulletList(slide, s.bullets, { x: 0.96, y: lowY + 0.14, w: 11.4, h: 0.86 }, theme, { fontSize: 12.5 })
      } else if (s.callout) {
        slide.addText(cleanText(s.callout), {
          x: 0.96,
          y: lowY + 0.16,
          w: 11.4,
          h: 0.78,
          fontSize: 13.5,
          italic: true,
          color: theme.text,
          fontFace: theme.headingFont,
          valign: 'middle',
          fit: 'shrink'
        })
      }
    }
    return
  }

  // 9. Two-Column Contrast — High-Contrast Light Tinted Panel vs. Rich Dark Panel (zero dull gray twins!)
  if (s.layout === 'two-column' || (s.rightColumn && s.rightColumn.length > 0)) {
    const leftItems =
      s.rightColumn && s.rightColumn.length > 0
        ? s.bullets
        : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const rightItems =
      s.rightColumn && s.rightColumn.length > 0
        ? s.rightColumn
        : s.bullets.slice(Math.ceil(s.bullets.length / 2))
    const colW = 5.76
    const colH = s.callout ? 4.18 : 5.02
    const leftIsDark = theme.darkSide === 'left'
    const rightIsDark = !leftIsDark

    // Left column
    addSurface(slide, { x: 0.72, y: topY + 0.04, w: colW, h: colH }, theme, leftIsDark ? 'dark' : 'tint', 0.16)
    addIconMedallion(
      slide,
      resolveSlideIcon(undefined, s.leftHeading || leftItems[0] || ''),
      leftIsDark ? theme.accent : theme.secondary,
      1.04,
      topY + 0.34,
      0.74
    )
    slide.addText(cleanText(s.leftHeading || 'Core analysis'), {
      x: 1.94,
      y: topY + 0.44,
      w: colW - 1.5,
      h: 0.54,
      fontSize: 18,
      bold: true,
      color: leftIsDark ? theme.darkPanelText : theme.headingText,
      fontFace: theme.bodyFont,
      valign: 'middle',
      fit: 'shrink'
    })
    addBulletList(
      slide,
      leftItems,
      { x: 1.04, y: topY + 1.32, w: colW - 0.64, h: colH - 1.52 },
      theme,
      { fontSize: 14, dark: leftIsDark }
    )

    // Right column
    const rightX = 6.84
    addSurface(slide, { x: rightX, y: topY + 0.04, w: colW, h: colH }, theme, rightIsDark ? 'dark' : 'tint', 0.16)
    addIconMedallion(
      slide,
      resolveSlideIcon(undefined, s.rightHeading || rightItems[0] || ''),
      rightIsDark ? theme.accent : theme.secondary,
      rightX + 0.32,
      topY + 0.34,
      0.74
    )
    slide.addText(cleanText(s.rightHeading || 'Implications'), {
      x: rightX + 1.22,
      y: topY + 0.44,
      w: colW - 1.5,
      h: 0.54,
      fontSize: 18,
      bold: true,
      color: rightIsDark ? theme.darkPanelText : theme.headingText,
      fontFace: theme.bodyFont,
      valign: 'middle',
      fit: 'shrink'
    })
    addBulletList(
      slide,
      rightItems,
      { x: rightX + 0.32, y: topY + 1.32, w: colW - 0.64, h: colH - 1.52 },
      theme,
      { fontSize: 14, dark: rightIsDark }
    )

    if (s.callout) {
      addSurface(slide, { x: 0.72, y: topY + colH + 0.2, w: 11.88, h: 0.76 }, theme, 'white', 0.14)
      slide.addText(cleanText(s.callout), {
        x: 0.98,
        y: topY + colH + 0.26,
        w: 11.36,
        h: 0.64,
        fontSize: 13.5,
        italic: true,
        color: theme.headingText,
        fontFace: theme.headingFont,
        valign: 'middle',
        fit: 'shrink'
      })
    }
    return
  }

  // 10. Bullets — Clean Elevated 2×2 Grid or 3-Column Medallion Cards + Dark Callout Bar (ZERO flat gray horizontal bars!)
  const items = s.bullets.length > 0 ? s.bullets : [s.heading]
  const hasCallout = Boolean(s.callout)
  const availH = hasCallout ? 3.92 : 4.98

  if (items.length === 4) {
    // Crisp 2×2 card grid with bold solid icon medallions
    const gapX = 0.28
    const gapY = 0.26
    const cardW = (11.88 - gapX) / 2
    const cardH = (availH - gapY) / 2
    items.forEach((pt, idx) => {
      const col = idx % 2
      const row = Math.floor(idx / 2)
      const x = 0.72 + col * (cardW + gapX)
      const y = topY + 0.04 + row * (cardH + gapY)
      const isTint = (col + row) % 2 === 0
      addSurface(slide, { x, y, w: cardW, h: cardH }, theme, isTint ? 'tint' : 'white', 0.14)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, pt),
        isTint ? theme.secondary : theme.accent,
        x + 0.28,
        y + (cardH - 0.68) / 2,
        0.68
      )
      slide.addText(toRichRuns(pt, theme.text, 14.5, theme.bodyFont), {
        x: x + 1.18,
        y: y + 0.16,
        w: cardW - 1.44,
        h: cardH - 0.32,
        valign: 'middle',
        lineSpacingMultiple: 1.24,
        fit: 'shrink'
      })
    })
  } else if (items.length === 3) {
    // 3 tall editorial medallion cards side-by-side
    const gap = 0.28
    const cardW = (11.88 - gap * 2) / 3
    items.forEach((pt, idx) => {
      const x = 0.72 + idx * (cardW + gap)
      addSurface(slide, { x, y: topY + 0.08, w: cardW, h: availH - 0.08 }, theme, idx === 1 ? 'white' : 'tint', 0.16)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, pt),
        idx === 1 ? theme.accent : theme.secondary,
        x + 0.3,
        topY + 0.4,
        0.78
      )
      slide.addText(toRichRuns(pt, theme.text, 15, theme.bodyFont), {
        x: x + 0.3,
        y: topY + 1.44,
        w: cardW - 0.6,
        h: availH - 1.72,
        valign: 'top',
        lineSpacingMultiple: 1.28,
        fit: 'shrink'
      })
    })
  } else {
    // 1–2 or 5+ items: balanced elevated cards
    const rowGap = 0.18
    const rowH = Math.min(1.45, Math.max(0.76, (availH - rowGap * (items.length - 1)) / items.length))
    items.forEach((pt, idx) => {
      const y = topY + 0.04 + idx * (rowH + rowGap)
      addSurface(slide, { x: 0.72, y, w: 11.88, h: rowH }, theme, idx % 2 === 0 ? 'tint' : 'white', 0.14)
      addIconMedallion(
        slide,
        resolveSlideIcon(undefined, pt),
        idx % 2 === 0 ? theme.secondary : theme.accent,
        1.0,
        y + (rowH - 0.56) / 2,
        0.56
      )
      slide.addText(toRichRuns(pt, theme.text, 14.5, theme.bodyFont), {
        x: 1.78,
        y: y + 0.08,
        w: 10.56,
        h: rowH - 0.16,
        valign: 'middle',
        fit: 'shrink'
      })
    })
  }

  if (s.callout) {
    const barY = topY + availH + 0.22
    addSurface(slide, { x: 0.72, y: barY, w: 11.88, h: 0.88 }, theme, 'dark', 0.14)
    addIconMedallion(slide, resolveSlideIcon(s.icon, s.callout), theme.accent, 0.96, barY + 0.14, 0.6)
    slide.addText(cleanText(s.callout), {
      x: 1.76,
      y: barY + 0.1,
      w: 10.58,
      h: 0.68,
      fontSize: 14,
      italic: true,
      color: theme.darkPanelText,
      fontFace: theme.headingFont,
      valign: 'middle',
      fit: 'shrink'
    })
  }
}

export interface RichPptxBuildResult {
  buffer: Buffer
  theme: DeckTheme
  visualLanguage: VisualLanguageId
  usedCustomTemplate?: boolean
  slideCount: number
  embeddedMediaCount: number
}

/**
 * Builds a complete 16:9 `.pptx` buffer in one of 5 genuinely distinct human visual languages
 * (`swiss-editorial`, `consulting-brief`, `whiteboard-sketch`, `photo-editorial`, `modern-studio`)
 * OR injects directly into a student-supplied `.pptx` template via `pptx-automizer`.
 */
export async function buildRichPptxBuffer(
  bp: DeliverableBlueprint,
  opts?: {
    course?: string
    themeId?: DeckThemeId
    visualLanguage?: VisualLanguageId
    customTemplatePath?: string
    allowNetworkMedia?: boolean
  }
): Promise<RichPptxBuildResult> {
  const courseName = opts?.course || bp.subtitle || ''
  const theme = selectDeckTheme(courseName, bp.title, opts?.themeId)
  const visualLanguage: VisualLanguageId = opts?.visualLanguage ?? 'modern-studio'

  // Optional: inject natively into the student's own custom `.pptx` Slide Master template first
  if (opts?.customTemplatePath) {
    const injected = await injectBlueprintIntoPptxTemplate(opts.customTemplatePath, bp, courseName)
    if (injected && injected.buffer.length > 4096) {
      return {
        buffer: injected.buffer,
        theme,
        visualLanguage,
        usedCustomTemplate: true,
        slideCount: injected.slideCount,
        embeddedMediaCount: 0
      }
    }
  }

  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE' // 13.333 × 7.5 in (16:9)
  pptx.author = 'AutoFill Desk'
  pptx.title = cleanText(bp.title)
  pptx.subject = cleanText(courseName)

  const offlineOnly =
    opts?.allowNetworkMedia === false ||
    isEvalMode() ||
    hasLlmInterceptor() ||
    isMockSolverEnabled() ||
    process.env.AUTOFILL_OFFLINE_MEDIA === '1'

  let embeddedMediaCount = 0
  let coverPhoto: WikimediaFigure | null = null
  const slidePhotos = new Map<number, WikimediaFigure>()

  if (!offlineOnly) {
    // Strictly fetch photos ONLY for slides that explicitly asked for a concrete photographable subject
    const usedUrls = new Set<string>()
    const photoTargets = bp.slides
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => s.layout === 'photo-split' && Boolean(s.imageQuery?.trim()))
      .slice(0, 3)

    const fetched = await Promise.all(
      photoTargets.map(async ({ s, idx }) => ({
        idx,
        fig: await fetchWikimediaFigure(s.imageQuery!.trim(), undefined, { embedBytes: true })
      }))
    )

    for (const { idx, fig } of fetched) {
      if (fig?.dataUri && !usedUrls.has(fig.imageUrl)) {
        usedUrls.add(fig.imageUrl)
        slidePhotos.set(idx, fig)
        embeddedMediaCount += 1
      }
    }
    coverPhoto = visualLanguage === 'photo-editorial' ? (slidePhotos.values().next().value ?? null) : null
  }

  const hasRefs = bp.citations.length > 0

  // Dispatch zero-card / non-template Visual Languages (`swiss-editorial`, `consulting-brief`,
  // `whiteboard-sketch` with Rough.js, `photo-editorial`) before falling back to `modern-studio`.
  if (
    renderDeckInVisualLanguage({
      pptx,
      language: visualLanguage,
      bp,
      courseName,
      theme,
      coverPhoto,
      slidePhotos
    })
  ) {
    const out = await pptx.write({ outputType: 'nodebuffer' })
    const buffer = withNotesParagraphs(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer))
    return {
      buffer,
      theme,
      visualLanguage,
      slideCount: 1 + bp.slides.length + (hasRefs ? 1 : 0),
      embeddedMediaCount
    }
  }

  // 1. Varied Executive Cover Slide (`modern-studio`)
  renderCoverSlide(pptx, bp, courseName, theme, coverPhoto)

  // 2. Content Slides
  bp.slides.forEach((s, idx) => {
    const slide = pptx.addSlide()
    renderContentSlide(slide, bp, courseName, s, theme, idx + 2, slidePhotos.get(idx) ?? null)
  })

  // 3. Clean Editorial References Slide
  if (hasRefs) {
    const refSlide = pptx.addSlide()
    refSlide.background = { color: theme.bg }
    const serif = isSerifFont(theme.headingFont)
    refSlide.addText('SOURCES', {
      x: 0.72,
      y: 0.38,
      w: 11.8,
      h: 0.28,
      fontSize: 10,
      bold: true,
      charSpacing: 1.6,
      color: theme.accent,
      fontFace: theme.bodyFont
    })
    refSlide.addText('References', {
      x: 0.72,
      y: 0.68,
      w: 11.8,
      h: 0.68,
      fontSize: 28,
      bold: !serif,
      color: theme.headingText,
      fontFace: theme.headingFont
    })
    addSurface(refSlide, { x: 0.72, y: 1.56, w: 11.88, h: 5.2 }, theme, 'tint', 0.14)
    const refText: PptxGenJS.TextProps[] = bp.citations.slice(0, 12).map((c, i) => ({
      text: `${i + 1}.  ${cleanText(c)}`,
      options: {
        fontSize: bp.citations.length > 8 ? 10.5 : 12,
        color: theme.text,
        fontFace: theme.bodyFont,
        breakLine: true,
        paraSpaceAfter: bp.citations.length > 8 ? 6 : 9
      }
    }))
    refSlide.addText(refText, {
      x: 1.0,
      y: 1.82,
      w: 11.32,
      h: 4.72,
      valign: 'top',
      fit: 'shrink'
    })
    const footerLeft =
      courseName && !bp.title.toLowerCase().includes(courseName.toLowerCase())
        ? `${cleanText(bp.title)}  ·  ${cleanText(courseName)}`
        : cleanText(bp.title)
    refSlide.addText(footerLeft, {
      x: 0.72,
      y: 7.06,
      w: 9.8,
      h: 0.26,
      fontSize: 9.5,
      color: theme.muted,
      fontFace: theme.bodyFont
    })
    refSlide.addText(String(bp.slides.length + 2), {
      x: 11.65,
      y: 7.06,
      w: 0.96,
      h: 0.26,
      fontSize: 9.5,
      bold: true,
      color: theme.muted,
      fontFace: theme.bodyFont,
      align: 'right'
    })
  }

  const out = await pptx.write({ outputType: 'nodebuffer' })
  const buffer = withNotesParagraphs(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer))
  return {
    buffer,
    theme,
    visualLanguage,
    slideCount: 1 + bp.slides.length + (hasRefs ? 1 : 0),
    embeddedMediaCount
  }
}
