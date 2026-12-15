/**
 * Headless visual generation (`portal/deliver/visual-renderer.ts`):
 *  - Publication-grade SVG charts via Apache ECharts SSR (`echarts`, pure Node, <20 ms, zero DOM).
 *  - Keyless Wikimedia Commons educational image lookup with automatic attribution (optional).
 */
import * as echarts from 'echarts'

export interface AcademicChartSeries {
  name: string
  data: number[]
}

export interface AcademicChartSpec {
  type: 'bar' | 'line' | 'pie'
  title?: string
  categories: string[]
  series: AcademicChartSeries[]
  yAxisLabel?: string
  width?: number
  height?: number
  palette?: string[]
  darkMode?: boolean
}

const DEFAULT_PALETTE = ['#0284C7', '#0F766E', '#B45309', '#6366F1', '#E11D48']

/**
 * Renders a crisp vector SVG chart headlessly in Node.js using Apache ECharts SSR (`ssr: true`).
 * Zero browser window required; completes in ~10–25 ms.
 */
export function renderChartSvg(spec: AcademicChartSpec): string {
  const width = Math.max(320, Math.min(1200, spec.width ?? 680))
  const height = Math.max(220, Math.min(800, spec.height ?? 380))
  const dark = Boolean(spec.darkMode)
  const fg = dark ? '#E6EDF3' : '#1E293B'
  const muted = dark ? '#94A3B8' : '#64748B'
  const gridLine = dark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.10)'
  const colors = (spec.palette && spec.palette.length > 0 ? spec.palette : DEFAULT_PALETTE).map((c) =>
    c.startsWith('#') ? c : `#${c}`
  )

  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    width,
    height
  })

  try {
    if (spec.type === 'pie') {
      const first = spec.series[0]
      const data = spec.categories.map((name, idx) => ({
        name,
        value: Number(first?.data[idx] ?? 0)
      }))
      chart.setOption({
        animation: false,
        color: colors,
        backgroundColor: 'transparent',
        ...(spec.title
          ? {
              title: {
                text: spec.title,
                left: 'center',
                top: 8,
                textStyle: { color: fg, fontSize: 15, fontWeight: 600 }
              }
            }
          : {}),
        legend: {
          bottom: 6,
          textStyle: { color: muted, fontSize: 11 }
        },
        series: [
          {
            type: 'pie',
            radius: ['36%', '68%'],
            center: ['50%', '50%'],
            label: { color: fg, fontSize: 11, formatter: '{b}: {d}%' },
            data
          }
        ]
      })
    } else {
      chart.setOption({
        animation: false,
        color: colors,
        backgroundColor: 'transparent',
        ...(spec.title
          ? {
              title: {
                text: spec.title,
                left: 16,
                top: 8,
                textStyle: { color: fg, fontSize: 15, fontWeight: 600 }
              }
            }
          : {}),
        legend:
          spec.series.length > 1
            ? {
                top: spec.title ? 34 : 8,
                right: 16,
                textStyle: { color: muted, fontSize: 11 }
              }
            : undefined,
        grid: {
          left: 56,
          right: 24,
          top: spec.title ? (spec.series.length > 1 ? 66 : 48) : 28,
          bottom: 42
        },
        xAxis: {
          type: 'category',
          data: spec.categories,
          axisLine: { lineStyle: { color: gridLine } },
          axisLabel: { color: muted, fontSize: 11 }
        },
        yAxis: {
          type: 'value',
          name: spec.yAxisLabel || '',
          nameTextStyle: { color: muted, fontSize: 11 },
          splitLine: { lineStyle: { color: gridLine } },
          axisLabel: { color: muted, fontSize: 11 }
        },
        series: spec.series.map((s) => ({
          name: s.name,
          type: spec.type,
          data: s.data,
          ...(spec.type === 'line' ? { smooth: false, symbolSize: 6, lineStyle: { width: 2.5 } } : { barMaxWidth: 42 })
        }))
      })
    }
    return chart.renderToSVGString()
  } finally {
    chart.dispose()
  }
}

/** Encodes a raw SVG string as a base64 `data:image/svg+xml;base64,...` URI for HTML/PDF/PPTX. */
export function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

/**
 * Extracts a chartable numeric dataset from a slide's `tableRows` (1 header row + >= 2 numeric
 * data rows) so quantitative tables can automatically render as crisp ECharts visuals too.
 */
export function chartSpecFromTableRows(
  tableRows: string[][] | undefined,
  title?: string
): AcademicChartSpec | null {
  if (!tableRows || tableRows.length < 3) return null
  const header = tableRows[0]
  if (!header || header.length < 2) return null

  // Parses plain numbers as well as formatted currency/unit strings like "$14.00/hr", "18.5%", "32,000"
  const parseNum = (raw: string): number | null => {
    const trimmed = String(raw || '').trim()
    if (!trimmed) return null
    const m = trimmed.match(/^[$€£¥]?\s*(-?\d{1,3}(?:,\d{3})+|-?\d+(?:\.\d+)?)\s*(?:%|\/[a-z]{1,6}|[kmb])?$/i)
    if (!m) return null
    const n = Number(m[1].replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }

  const dataRows = tableRows.slice(1)
  const numericCols: number[] = []
  for (let col = 1; col < header.length; col++) {
    const parsed = dataRows.map((row) => parseNum(row[col] || ''))
    const valid = parsed.filter((v): v is number => v !== null)
    if (valid.length < 2) continue
    // Require all rows numeric (or >= 75% for larger tables) AND compatible scale so a chart isn't distorted
    if (valid.length === dataRows.length || (dataRows.length >= 4 && valid.length / dataRows.length >= 0.75)) {
      const positives = valid.map((v) => Math.abs(v)).filter((v) => v > 0)
      const minPos = positives.length > 0 ? Math.min(...positives) : 1
      const maxPos = positives.length > 0 ? Math.max(...positives) : 1
      if (maxPos / minPos <= 100) {
        numericCols.push(col)
      }
    }
  }
  if (numericCols.length === 0) return null

  const categories = dataRows.map((r) => String(r[0] || '').trim().slice(0, 28))
  const series: AcademicChartSeries[] = numericCols.slice(0, 3).map((col) => ({
    name: String(header[col] || `Series ${col}`).trim().slice(0, 28),
    data: dataRows.map((r) => parseNum(r[col] || '') ?? 0)
  }))
  const isTimeSeries = categories.every((c) => /^(?:19|20)\d{2}\b|^Q[1-4]\b|^Week\s*\d+/i.test(c))
  return {
    type: isTimeSeries ? 'line' : 'bar',
    title,
    categories,
    series
  }
}

export interface WikimediaFigure {
  title: string
  imageUrl: string
  attribution: string
  sourceUrl: string
  /** Base64 data URI (`data:image/jpeg;base64,...`) ready for offline embedding in `.pptx` / HTML. */
  dataUri?: string
}

const IMAGE_DOWNLOAD_MAX_BYTES = 1_600_000

/**
 * Keyless Wikipedia / Wikimedia curated editorial photography lookup.
 * Uses Wikipedia's `pageimages` API (human-curated lead photographs for encyclopedic topics,
 * skipping flags, maps, seals, and logos). When `embedBytes` is true, downloads the JPEG/PNG bytes
 * into a self-contained base64 data URI so generated `.pptx` files work 100% offline.
 */
export async function fetchWikimediaFigure(
  query: string,
  signal?: AbortSignal,
  opts?: { embedBytes?: boolean; skipUrls?: Set<string> }
): Promise<WikimediaFigure | null> {
  const q = String(query || '').trim()
  if (!q) return null
  const ua = 'AutoFillDesk/1.0 (https://autofilldesk.app; academic study assistant)'
  const url =
    'https://en.wikipedia.org/w/api.php?' +
    new URLSearchParams({
      action: 'query',
      format: 'json',
      generator: 'search',
      gsrsearch: q,
      gsrlimit: '8',
      prop: 'pageimages|info',
      piprop: 'thumbnail|name',
      pithumbsize: '960',
      inprop: 'url'
    }).toString()
  try {
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
      : AbortSignal.timeout(6000)
    const res = await fetch(url, { headers: { 'User-Agent': ua }, signal: reqSignal })
    if (!res.ok) return null
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            index?: number
            title?: string
            fullurl?: string
            pageimage?: string
            thumbnail?: { source?: string; width?: number; height?: number }
          }
        >
      }
    }
    const pages = Object.values(data.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    )
    for (const p of pages) {
      const thumb = p.thumbnail
      const src = thumb?.source || ''
      const fileName = p.pageimage || src
      if (!src) continue
      if (opts?.skipUrls?.has(src)) continue
      // Keep crisp real photographs; skip flags, locator maps, SVGs, logos, seals, icons
      if (/\.svg(?:\b|\/|\?)/i.test(fileName) || /\.svg(?:\b|\/|\?)/i.test(src)) continue
      if (/\b(flag|logo|icon|seal|coat_of_arms|signature|map|locator|in_united_states|blank|chart|diagram|cover)\b/i.test(fileName)) {
        continue
      }
      if (thumb?.width && thumb?.height && (thumb.width < 360 || thumb.height < 240)) continue
      if (thumb?.width && thumb?.height && (thumb.width / thumb.height > 2.4 || thumb.height / thumb.width > 1.8)) {
        continue
      }

      let dataUri: string | undefined
      if (opts?.embedBytes) {
        try {
          const imgRes = await fetch(src, { headers: { 'User-Agent': ua }, signal: reqSignal })
          if (!imgRes.ok) continue
          const mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase()
          if (!/^image\/(jpeg|jpg|png)$/.test(mime)) continue
          const arrBuf = await imgRes.arrayBuffer()
          if (arrBuf.byteLength < 6000 || arrBuf.byteLength > IMAGE_DOWNLOAD_MAX_BYTES) continue
          dataUri = `data:${mime === 'image/jpg' ? 'image/jpeg' : mime};base64,${Buffer.from(arrBuf).toString('base64')}`
        } catch {
          continue
        }
      }

      const pageTitle = String(p.title || q).trim()
      return {
        title: pageTitle,
        imageUrl: src,
        attribution: `${pageTitle} · Wikimedia Commons`,
        sourceUrl: p.fullurl || src,
        ...(dataUri ? { dataUri } : {})
      }
    }
    return null
  } catch {
    return null
  }
}

const PHOTO_SKIP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'under', 'over', 'into', 'how', 'why', 'what', 'when',
  'final', 'project', 'presentation', 'slide', 'slides', 'course', 'class', 'unit', 'week',
  'economic', 'economics', 'market', 'structure', 'strong', 'dollar', 'analysis', 'impact',
  'overview', 'introduction', 'conclusion', 'strategic', 'business', 'broader', 'situation',
  'effects', 'indirect', 'direct', 'induced', 'evolution', 'industry', 'mission', 'operations',
  'small', 'group', 'higher', 'margins', 'capture', 'faster', 'than', 'through', 'shocks',
  'macro', 'micro', 'policy', 'trade', 'model', 'theory', 'case', 'study', 'paper', 'report'
])

/**
 * Derives concrete, photographable Wikipedia search keywords from a slide's explicit `imageQuery`
 * or place/topic nouns in its heading & deck title.
 */
export function inferPhotoQueryForSlide(
  explicitQuery: string | undefined,
  heading: string,
  deckTitle: string
): string | null {
  if (explicitQuery && explicitQuery.trim().length >= 3) {
    return explicitQuery.trim().slice(0, 70)
  }
  const combined = `${heading} ${deckTitle}`
  const concreteTokens = (combined.match(/[A-Za-z][A-Za-z'-]{3,}/g) ?? []).filter(
    (w) => !PHOTO_SKIP_WORDS.has(w.toLowerCase())
  )
  // Prefer concrete geographic/domain nouns first
  const priority = concreteTokens.filter((w) =>
    /^(hawaii|oahu|honolulu|waikiki|maui|kauai|japan|tokyo|europe|california|seattle|rainforest|valley|coast|ocean|beach|solar|wind|farm|housing|transit|hospital|university|factory|harbor|mountain|island|river|energy|coral|reef|hotel|tourism|agriculture|forest|climate|battery|bridge|city)$/i.test(
      w
    )
  )
  const chosen = [...new Set([...priority, ...concreteTokens])].slice(0, 3)
  return chosen.length > 0 ? chosen.join(' ') : null
}
