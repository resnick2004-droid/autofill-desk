/**
 * Offline Crisp Vector-to-PNG Icon Library (`portal/deliver/icon-library.ts`).
 *
 * Pure TypeScript + Node `zlib` (ZERO native binaries, ZERO external API calls, works 100% offline
 * in packaged Electron builds, PowerPoint, Keynote, and Google Slides). Rasterizes 24 clean
 * Lucide-style geometric stroke icons onto a 64×64 transparent RGBA PNG tinted to the active
 * presentation theme's accent or secondary color.
 */
import { deflateSync } from 'zlib'

export type SlideIconName =
  | 'compass'
  | 'waves'
  | 'target'
  | 'users'
  | 'chart'
  | 'trend-up'
  | 'trend-down'
  | 'dollar'
  | 'globe'
  | 'leaf'
  | 'shield'
  | 'clock'
  | 'layers'
  | 'check'
  | 'alert'
  | 'book'
  | 'building'
  | 'spark'
  | 'map-pin'
  | 'scale'
  | 'briefcase'
  | 'lightbulb'
  | 'flag'
  | 'arrow-right'

type IconPrimitive =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; w?: number }
  | { kind: 'circle'; cx: number; cy: number; r: number; w?: number; fill?: boolean }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; sw?: number; fill?: boolean }
  | { kind: 'poly'; pts: Array<[number, number]>; w?: number }

/** Clean 24×24 coordinate icon definitions (scaled cleanly to 64×64 PNG). */
const ICON_DEFS: Record<SlideIconName, IconPrimitive[]> = {
  compass: [
    { kind: 'circle', cx: 12, cy: 12, r: 9 },
    { kind: 'poly', pts: [[16, 8], [13.5, 13.5], [8, 16], [10.5, 10.5], [16, 8]] }
  ],
  waves: [
    { kind: 'poly', pts: [[3, 9], [6, 7], [9, 9], [12, 7], [15, 9], [18, 7], [21, 9]] },
    { kind: 'poly', pts: [[3, 15], [6, 13], [9, 15], [12, 13], [15, 15], [18, 13], [21, 15]] }
  ],
  target: [
    { kind: 'circle', cx: 12, cy: 12, r: 9 },
    { kind: 'circle', cx: 12, cy: 12, r: 5 },
    { kind: 'circle', cx: 12, cy: 12, r: 1.8, fill: true }
  ],
  users: [
    { kind: 'circle', cx: 9, cy: 8, r: 3.2 },
    { kind: 'poly', pts: [[3.5, 19], [5, 15], [9, 14], [13, 15], [14.5, 19]] },
    { kind: 'circle', cx: 16.5, cy: 9, r: 2.5 },
    { kind: 'poly', pts: [[16, 14.5], [19.5, 15.5], [20.8, 19]] }
  ],
  chart: [
    { kind: 'line', x1: 4, y1: 19, x2: 20, y2: 19 },
    { kind: 'rect', x: 5.5, y: 12, w: 3, h: 7, fill: true },
    { kind: 'rect', x: 10.5, y: 7.5, w: 3, h: 11.5, fill: true },
    { kind: 'rect', x: 15.5, y: 4.5, w: 3, h: 14.5, fill: true }
  ],
  'trend-up': [
    { kind: 'poly', pts: [[3.5, 17], [9.5, 11], [13.5, 14.5], [20.5, 7]] },
    { kind: 'poly', pts: [[15.5, 7], [20.5, 7], [20.5, 12]] }
  ],
  'trend-down': [
    { kind: 'poly', pts: [[3.5, 7], [9.5, 13], [13.5, 9.5], [20.5, 17]] },
    { kind: 'poly', pts: [[15.5, 17], [20.5, 17], [20.5, 12]] }
  ],
  dollar: [
    { kind: 'line', x1: 12, y1: 3, x2: 12, y2: 21 },
    { kind: 'poly', pts: [[16.5, 7.5], [14, 5.8], [10, 5.8], [8, 7.8], [8.5, 10.5], [15.5, 13], [16, 16], [14, 18], [9.8, 18], [7.5, 16.2]] }
  ],
  globe: [
    { kind: 'circle', cx: 12, cy: 12, r: 9 },
    { kind: 'line', x1: 3.5, y1: 12, x2: 20.5, y2: 12 },
    { kind: 'line', x1: 12, y1: 3, x2: 12, y2: 21 },
    { kind: 'poly', pts: [[12, 3], [8.5, 8], [8.5, 16], [12, 21]] },
    { kind: 'poly', pts: [[12, 3], [15.5, 8], [15.5, 16], [12, 21]] }
  ],
  leaf: [
    { kind: 'poly', pts: [[5, 19], [6, 10], [11, 5.5], [19, 5], [18.5, 13], [14, 18], [5, 19]] },
    { kind: 'line', x1: 5, y1: 19, x2: 15, y2: 9 }
  ],
  shield: [
    { kind: 'poly', pts: [[12, 3], [19, 6], [18.5, 13], [15.5, 17.5], [12, 20.5], [8.5, 17.5], [5.5, 13], [5, 6], [12, 3]] },
    { kind: 'poly', pts: [[9, 12], [11.2, 14.3], [15.5, 9.8]] }
  ],
  clock: [
    { kind: 'circle', cx: 12, cy: 12, r: 9 },
    { kind: 'line', x1: 12, y1: 7, x2: 12, y2: 12 },
    { kind: 'line', x1: 12, y1: 12, x2: 16, y2: 14.2 }
  ],
  layers: [
    { kind: 'poly', pts: [[12, 4], [20, 8.5], [12, 13], [4, 8.5], [12, 4]] },
    { kind: 'poly', pts: [[4, 13], [12, 17.5], [20, 13]] },
    { kind: 'poly', pts: [[4, 16.5], [12, 21], [20, 16.5]] }
  ],
  check: [
    { kind: 'circle', cx: 12, cy: 12, r: 9 },
    { kind: 'poly', pts: [[8, 12.2], [10.8, 15], [16.5, 9]] }
  ],
  alert: [
    { kind: 'poly', pts: [[12, 4], [20.5, 19], [3.5, 19], [12, 4]] },
    { kind: 'line', x1: 12, y1: 9.5, x2: 12, y2: 14 },
    { kind: 'circle', cx: 12, cy: 16.6, r: 1, fill: true }
  ],
  book: [
    { kind: 'poly', pts: [[4, 6], [10.5, 6], [12, 8], [13.5, 6], [20, 6], [20, 18.5], [13.5, 18.5], [12, 20], [10.5, 18.5], [4, 18.5], [4, 6]] },
    { kind: 'line', x1: 12, y1: 8, x2: 12, y2: 20 }
  ],
  building: [
    { kind: 'rect', x: 5, y: 4, w: 14, h: 16 },
    { kind: 'rect', x: 8, y: 7, w: 2.2, h: 2.2, fill: true },
    { kind: 'rect', x: 13.8, y: 7, w: 2.2, h: 2.2, fill: true },
    { kind: 'rect', x: 8, y: 11.5, w: 2.2, h: 2.2, fill: true },
    { kind: 'rect', x: 13.8, y: 11.5, w: 2.2, h: 2.2, fill: true },
    { kind: 'line', x1: 10.5, y1: 20, x2: 10.5, y2: 16.5 },
    { kind: 'line', x1: 13.5, y1: 20, x2: 13.5, y2: 16.5 }
  ],
  spark: [
    { kind: 'poly', pts: [[12, 3], [14.2, 9.8], [21, 12], [14.2, 14.2], [12, 21], [9.8, 14.2], [3, 12], [9.8, 9.8], [12, 3]] }
  ],
  'map-pin': [
    { kind: 'circle', cx: 12, cy: 9.5, r: 5.5 },
    { kind: 'poly', pts: [[7.5, 12.5], [12, 20.5], [16.5, 12.5]] },
    { kind: 'circle', cx: 12, cy: 9.5, r: 2, fill: true }
  ],
  scale: [
    { kind: 'line', x1: 12, y1: 4, x2: 12, y2: 19 },
    { kind: 'line', x1: 7.5, y1: 19, x2: 16.5, y2: 19 },
    { kind: 'line', x1: 5, y1: 7.5, x2: 19, y2: 7.5 },
    { kind: 'poly', pts: [[5, 7.5], [3, 13.5], [7, 13.5], [5, 7.5]] },
    { kind: 'poly', pts: [[19, 7.5], [17, 13.5], [21, 13.5], [19, 7.5]] }
  ],
  briefcase: [
    { kind: 'rect', x: 3.5, y: 8, w: 17, h: 11.5 },
    { kind: 'poly', pts: [[8.5, 8], [8.5, 5], [15.5, 5], [15.5, 8]] },
    { kind: 'line', x1: 3.5, y1: 13, x2: 20.5, y2: 13 }
  ],
  lightbulb: [
    { kind: 'circle', cx: 12, cy: 9.5, r: 5.5 },
    { kind: 'line', x1: 9.5, y1: 16.5, x2: 14.5, y2: 16.5 },
    { kind: 'line', x1: 10, y1: 19.5, x2: 14, y2: 19.5 }
  ],
  flag: [
    { kind: 'line', x1: 6, y1: 4, x2: 6, y2: 20.5 },
    { kind: 'poly', pts: [[6, 5], [18.5, 5], [16, 9.5], [18.5, 14], [6, 14]] }
  ],
  'arrow-right': [
    { kind: 'line', x1: 4, y1: 12, x2: 19.5, y2: 12 },
    { kind: 'poly', pts: [[13.5, 6.5], [19.5, 12], [13.5, 17.5]] }
  ]
}

const VALID_ICON_NAMES = new Set<string>(Object.keys(ICON_DEFS))

/** Infers a domain-appropriate crisp icon from slide text or an explicit model icon hint. */
export function resolveSlideIcon(hint: string | undefined, text: string): SlideIconName {
  const cleanHint = String(hint || '').trim().toLowerCase()
  if (VALID_ICON_NAMES.has(cleanHint)) return cleanHint as SlideIconName

  const hay = text.toLowerCase()
  if (/\b(ocean|reef|snorkel|water|marine|coast|sea|beach|canoe|bay|island)\b/.test(hay)) return 'waves'
  if (/\b(dollar|wage|cost|price|revenue|stimulus|tax|budget|income|currency|payroll|profit|fee)\b/.test(hay)) return 'dollar'
  if (/\b(growth|rise|boom|increase|gain|expand|ripple|multiplier)\b/.test(hay)) return 'trend-up'
  if (/\b(decline|drop|cool|recession|downturn|shrink|risk|harm|hurt|hurts|threat|loss|cut|negative|con|cons|challenge)\b/.test(hay)) return 'alert'
  if (/\b(help|helps|benefit|benefits|positive|pro|pros|advantage|strength|upside|support)\b/.test(hay)) return 'check'
  if (/\b(chart|data|stat|arrival|estimate|survey|metric|percent|rate)\b/.test(hay)) return 'chart'
  if (/\b(target|audience|customer|segment|family|visitor|guest|worker|labor|staff|community|people)\b/.test(hay)) return 'users'
  if (/\b(location|where|harbor|oahu|hawaii|city|region|geography|map|site)\b/.test(hay)) return 'map-pin'
  if (/\b(sustainab|eco|climate|environment|green|nature|forest|energy|solar|carbon)\b/.test(hay)) return 'leaf'
  if (/\b(timeline|history|evolution|changed|year|decade|phase|schedule|roadmap)\b/.test(hay)) return 'clock'
  if (/\b(market structure|monopol|oligopol|competition|compare|versus|tradeoff|balance|verdict)\b/.test(hay)) return 'scale'
  if (/\b(mission|vision|goal|strategy|objective|focus)\b/.test(hay)) return 'target'
  if (/\b(global|international|foreign|world|import|export|exchange)\b/.test(hay)) return 'globe'
  if (/\b(policy|protect|safety|regulation|permit|law|governance)\b/.test(hay)) return 'shield'
  if (/\b(company|firm|business|hotel|resort|industry|enterprise|operation)\b/.test(hay)) return 'building'
  if (/\b(culture|history|reading|study|research|education|theory|model)\b/.test(hay)) return 'book'
  if (/\b(takeaway|conclusion|summary|recommend|next step|action)\b/.test(hay)) return 'check'
  if (/\b(idea|innovation|concept|insight|opportunity)\b/.test(hay)) return 'lightbulb'
  return 'compass'
}

// ---------------------------------------------------------------------------
// Minimal Pure-JS Anti-Aliased PNG Rasterizer (zero native binaries)
// ---------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([len, tag, data, crc])
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = width * 4 + 1
  const raw = Buffer.alloc(rowStride * height)
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0 // filter: None
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * rowStride + 1)
  }
  const idat = deflateSync(raw, { level: 6 })
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '').trim()
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
  }
  return [15, 118, 110]
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(px - x1, py - y1)
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

function sampleIconCoverage(primitives: IconPrimitive[], gx: number, gy: number, strokeScale = 1.28): boolean {
  const defaultHalfStroke = 1.2 * strokeScale
  for (const p of primitives) {
    if (p.kind === 'line') {
      const half = ((p.w ?? 2.0) * strokeScale) / 2
      if (distToSegment(gx, gy, p.x1, p.y1, p.x2, p.y2) <= half) return true
    } else if (p.kind === 'poly') {
      const half = ((p.w ?? 2.0) * strokeScale) / 2
      for (let i = 0; i < p.pts.length - 1; i++) {
        const [x1, y1] = p.pts[i]
        const [x2, y2] = p.pts[i + 1]
        if (distToSegment(gx, gy, x1, y1, x2, y2) <= half) return true
      }
    } else if (p.kind === 'circle') {
      const d = Math.hypot(gx - p.cx, gy - p.cy)
      if (p.fill) {
        if (d <= p.r * 1.08) return true
      } else {
        const half = ((p.w ?? 2.0) * strokeScale) / 2
        if (Math.abs(d - p.r) <= half) return true
      }
    } else if (p.kind === 'rect') {
      if (p.fill) {
        if (gx >= p.x && gx <= p.x + p.w && gy >= p.y && gy <= p.y + p.h) return true
      } else {
        const half = ((p.sw ?? 2.0) * strokeScale) / 2 || defaultHalfStroke
        const onTop = distToSegment(gx, gy, p.x, p.y, p.x + p.w, p.y) <= half
        const onBot = distToSegment(gx, gy, p.x, p.y + p.h, p.x + p.w, p.y + p.h) <= half
        const onLeft = distToSegment(gx, gy, p.x, p.y, p.x, p.y + p.h) <= half
        const onRight = distToSegment(gx, gy, p.x + p.w, p.y, p.x + p.w, p.y + p.h) <= half
        if (onTop || onBot || onLeft || onRight) return true
      }
    }
  }
  return false
}

const iconCache = new Map<string, string>()

/**
 * Renders a retina-crisp 128×128 anti-aliased transparent PNG data URI (typically as a bold solid
 * circular medallion with crisp white icon strokes inside `badgeBgHex`). Cached in memory.
 */
export function renderIconPngDataUri(
  name: SlideIconName,
  strokeHex: string,
  badgeBgHex?: string
): string {
  const key = `${name}:${strokeHex}:${badgeBgHex || ''}`
  const cached = iconCache.get(key)
  if (cached) return cached

  const size = 128
  const rgba = new Uint8Array(size * size * 4)
  const [sr, sg, sb] = parseHexRgb(strokeHex)
  const badgeRgb = badgeBgHex ? parseHexRgb(badgeBgHex) : null
  const primitives = ICON_DEFS[name] ?? ICON_DEFS.compass
  const pad = badgeRgb ? 30 : 12
  const inner = size - pad * 2

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let strokeHits = 0
      let badgeHits = 0
      // 2×2 supersampling for crisp anti-aliased edges
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const px = x + (sx + 0.5) / 2
          const py = y + (sy + 0.5) / 2
          if (badgeRgb) {
            const dCenter = Math.hypot(px - size / 2, py - size / 2)
            if (dCenter <= size / 2 - 2) badgeHits += 1
          }
          const gx = ((px - pad) / inner) * 24
          const gy = ((py - pad) / inner) * 24
          if (gx >= -1.5 && gx <= 25.5 && gy >= -1.5 && gy <= 25.5) {
            if (sampleIconCoverage(primitives, gx, gy, 1.3)) strokeHits += 1
          }
        }
      }
      const idx = (y * size + x) * 4
      const sAlpha = strokeHits / 4
      if (badgeRgb) {
        const bAlpha = badgeHits / 4
        if (bAlpha > 0 || sAlpha > 0) {
          const [br, bg, bb] = badgeRgb
          const outA = Math.min(1, sAlpha + bAlpha * (1 - sAlpha))
          const r = outA > 0 ? Math.round((sr * sAlpha + br * bAlpha * (1 - sAlpha)) / outA) : 0
          const g = outA > 0 ? Math.round((sg * sAlpha + bg * bAlpha * (1 - sAlpha)) / outA) : 0
          const b = outA > 0 ? Math.round((sb * sAlpha + bb * bAlpha * (1 - sAlpha)) / outA) : 0
          rgba[idx] = r
          rgba[idx + 1] = g
          rgba[idx + 2] = b
          rgba[idx + 3] = Math.round(outA * 255)
        }
      } else if (sAlpha > 0) {
        rgba[idx] = sr
        rgba[idx + 1] = sg
        rgba[idx + 2] = sb
        rgba[idx + 3] = Math.round(sAlpha * 255)
      }
    }
  }

  const uri = `data:image/png;base64,${encodeRgbaPng(size, size, rgba).toString('base64')}`
  iconCache.set(key, uri)
  return uri
}

