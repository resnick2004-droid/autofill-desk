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

  const parseNum = (raw: string): number | null => {
    const cleaned = String(raw || '')
      .replace(/[$€£¥,%]/g, '')
      .replace(/,/g, '')
      .trim()
    if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }

  const numericCols: number[] = []
  for (let col = 1; col < header.length; col++) {
    const allNumeric = tableRows.slice(1).every((row) => parseNum(row[col] || '') !== null)
    if (allNumeric) numericCols.push(col)
  }
  if (numericCols.length === 0) return null

  const categories = tableRows.slice(1).map((r) => String(r[0] || '').trim().slice(0, 28))
  const series: AcademicChartSeries[] = numericCols.slice(0, 3).map((col) => ({
    name: String(header[col] || `Series ${col}`).trim().slice(0, 28),
    data: tableRows.slice(1).map((r) => parseNum(r[col] || '') ?? 0)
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
}

/**
 * Keyless Wikimedia Commons image lookup for freely licensed educational photography/diagrams.
 * Returns `null` cleanly if offline, rate-limited, or no clean image matches.
 */
export async function fetchWikimediaFigure(
  query: string,
  signal?: AbortSignal
): Promise<WikimediaFigure | null> {
  const q = String(query || '').trim()
  if (!q) return null
  const url =
    'https://commons.wikimedia.org/w/api.php?' +
    new URLSearchParams({
      action: 'query',
      format: 'json',
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `${q} filetype:bitmap`,
      gsrlimit: '5',
      prop: 'imageinfo',
      iiprop: 'url|extmetadata|mime',
      iiurlwidth: '960'
    }).toString()
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AutoFillDesk/1.0 (academic presentation assistant)' },
      signal
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string
            imageinfo?: Array<{
              thumburl?: string
              url?: string
              descriptionurl?: string
              mime?: string
              extmetadata?: {
                Artist?: { value?: string }
                LicenseShortName?: { value?: string }
              }
            }>
          }
        >
      }
    }
    const pages = Object.values(data.query?.pages ?? {})
    for (const p of pages) {
      const info = p.imageinfo?.[0]
      if (!info?.thumburl || !info.mime || !/^image\/(jpeg|png|webp)$/i.test(info.mime)) continue
      const artist = String(info.extmetadata?.Artist?.value || 'Wikimedia Commons')
        .replace(/<[^>]+>/g, '')
        .trim()
        .slice(0, 60)
      const license = String(info.extmetadata?.LicenseShortName?.value || 'CC').trim()
      return {
        title: String(p.title || q).replace(/^File:/i, ''),
        imageUrl: info.thumburl,
        attribution: `${artist} (${license}) · Wikimedia Commons`,
        sourceUrl: info.descriptionurl || info.url || info.thumburl
      }
    }
    return null
  } catch {
    return null
  }
}
