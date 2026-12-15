/**
 * Pure-Node `Rough.js` Hand-Drawn Sketch Renderer (`portal/deliver/rough-renderer.ts`).
 *
 * Uses `roughjs`'s pure mathematical path generator (`rough.generator()`) and rasterizes its
 * organic cubic Bézier strokes directly to crisp anti-aliased transparent PNG data URIs via Node's
 * built-in `zlib` — ZERO DOM, ZERO native binaries, 100% identical in Apple Keynote, Microsoft
 * PowerPoint, Google Slides, `.docx`, and `.pdf`.
 */
import rough from 'roughjs'
import type { Options as RoughOptions, Drawable } from 'roughjs/bin/core'
import { deflateSync } from 'zlib'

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
  ihdr[8] = 8
  ihdr[9] = 6
  const rowStride = width * 4 + 1
  const raw = Buffer.alloc(rowStride * height)
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * rowStride + 1)
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = String(hex || '1E293B').replace(/^#/, '')
  const v = parseInt(clean.length === 6 ? clean : '1E293B', 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** Alpha-blends a single anti-aliased pixel onto the RGBA buffer. */
function blendPixel(
  rgba: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  alpha: number
): void {
  if (x < 0 || y < 0 || x >= w || y >= h || alpha <= 0) return
  const idx = (y * w + x) * 4
  const a = Math.min(1, alpha)
  const dstA = rgba[idx + 3] / 255
  const outA = a + dstA * (1 - a)
  if (outA <= 0) return
  rgba[idx] = Math.round((r * a + rgba[idx] * dstA * (1 - a)) / outA)
  rgba[idx + 1] = Math.round((g * a + rgba[idx + 1] * dstA * (1 - a)) / outA)
  rgba[idx + 2] = Math.round((b * a + rgba[idx + 2] * dstA * (1 - a)) / outA)
  rgba[idx + 3] = Math.round(outA * 255)
}

/** Draws an anti-aliased rounded-cap line segment directly into the RGBA buffer. */
function drawSegment(
  rgba: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
  strokeWidth: number,
  opacity = 1
): void {
  const half = Math.max(0.6, strokeWidth / 2)
  const pad = Math.ceil(half + 1.5)
  const minX = Math.max(0, Math.floor(Math.min(x0, x1)) - pad)
  const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1)) + pad)
  const minY = Math.max(0, Math.floor(Math.min(y0, y1)) - pad)
  const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1)) + pad)
  const dx = x1 - x0
  const dy = y1 - y0
  const lenSq = dx * dx + dy * dy

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      let dist: number
      if (lenSq < 1e-6) {
        dist = Math.hypot(px + 0.5 - x0, py + 0.5 - y0)
      } else {
        const t = Math.max(0, Math.min(1, ((px + 0.5 - x0) * dx + (py + 0.5 - y0) * dy) / lenSq))
        dist = Math.hypot(px + 0.5 - (x0 + t * dx), py + 0.5 - (y0 + t * dy))
      }
      const cov = Math.max(0, Math.min(1, half + 0.65 - dist))
      if (cov > 0.01) {
        blendPixel(rgba, w, h, px, py, r, g, b, cov * opacity)
      }
    }
  }
}

/** Rasterizes Rough.js `M x y`, `L x y`, and `C x1 y1 x2 y2 x3 y3` path strings onto an RGBA canvas. */
function rasterizeRoughPath(
  rgba: Uint8Array,
  w: number,
  h: number,
  d: string,
  hexColor: string,
  strokeWidth: number,
  opacity = 1
): void {
  const [r, g, b] = parseHexColor(hexColor)
  const tokens = d.match(/[MLCQZmlcqz]|-?\d*\.?\d+(?:e[+-]?\d+)?/g)
  if (!tokens) return

  let i = 0
  let cx = 0
  let cy = 0
  let cmd = ''

  while (i < tokens.length) {
    const tk = tokens[i]
    if (/^[MLCQZmlcqz]$/.test(tk)) {
      cmd = tk
      i += 1
      continue
    }
    if (cmd === 'M') {
      cx = Number(tokens[i++])
      cy = Number(tokens[i++])
      cmd = 'L'
    } else if (cmd === 'L') {
      const nx = Number(tokens[i++])
      const ny = Number(tokens[i++])
      drawSegment(rgba, w, h, cx, cy, nx, ny, r, g, b, strokeWidth, opacity)
      cx = nx
      cy = ny
    } else if (cmd === 'C') {
      const x1 = Number(tokens[i++])
      const y1 = Number(tokens[i++])
      const x2 = Number(tokens[i++])
      const y2 = Number(tokens[i++])
      const x3 = Number(tokens[i++])
      const y3 = Number(tokens[i++])
      const approxLen = Math.hypot(x3 - cx, y3 - cy) + Math.hypot(x1 - cx, y1 - cy)
      const steps = Math.max(6, Math.min(20, Math.ceil(approxLen / 10)))
      let px = cx
      let py = cy
      for (let s = 1; s <= steps; s++) {
        const t = s / steps
        const mt = 1 - t
        const nx = mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3
        const ny = mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3
        drawSegment(rgba, w, h, px, py, nx, ny, r, g, b, strokeWidth, opacity)
        px = nx
        py = ny
      }
      cx = x3
      cy = y3
    } else {
      i += 1
    }
  }
}

const roughCache = new Map<string, string>()

function renderDrawablesToPng(
  width: number,
  height: number,
  drawables: Array<{ drawable: Drawable; opacity?: number }>,
  cacheKey: string
): string {
  const hit = roughCache.get(cacheKey)
  if (hit) return hit

  const gen = rough.generator()
  const rgba = new Uint8Array(width * height * 4)

  for (const item of drawables) {
    const paths = gen.toPaths(item.drawable)
    for (const p of paths) {
      if (!p.d || p.stroke === 'none') continue
      const color = p.stroke && p.stroke !== 'none' ? p.stroke : p.fill || '#1E293B'
      const sw = Math.max(1.2, p.strokeWidth || 2.0)
      rasterizeRoughPath(rgba, width, height, p.d, color, sw, item.opacity ?? 1)
    }
  }

  const uri = `data:image/png;base64,${encodeRgbaPng(width, height, rgba).toString('base64')}`
  roughCache.set(cacheKey, uri)
  return uri
}

/** Organic hand-drawn sketchy card/frame with optional soft diagonal hachure shading. */
export function renderRoughBoxPng(opts: {
  widthPx?: number
  heightPx?: number
  strokeHex: string
  fillHex?: string
  fillStyle?: RoughOptions['fillStyle']
  roughness?: number
  strokeWidth?: number
  seed?: number
}): string {
  const w = Math.max(120, Math.min(720, Math.round(opts.widthPx ?? 480)))
  const h = Math.max(80, Math.min(540, Math.round(opts.heightPx ?? 280)))
  const pad = 12
  const key = `box:${w}:${h}:${opts.strokeHex}:${opts.fillHex || ''}:${opts.fillStyle || ''}:${opts.roughness ?? 1.4}:${opts.seed ?? 1}`
  const hit = roughCache.get(key)
  if (hit) return hit

  const gen = rough.generator()
  const rect = gen.rectangle(pad, pad, w - pad * 2, h - pad * 2, {
    stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
    strokeWidth: opts.strokeWidth ?? 2.4,
    roughness: opts.roughness ?? 1.45,
    bowing: 1.2,
    fill: opts.fillHex ? `#${opts.fillHex.replace(/^#/, '')}` : undefined,
    fillStyle: opts.fillStyle ?? 'hachure',
    hachureGap: 10,
    fillWeight: 1.1,
    seed: opts.seed ?? 7
  })
  return renderDrawablesToPng(w, h, [{ drawable: rect }], key)
}

/** Hand-drawn ink highlighter ellipse to circle a big statistic or key word. */
export function renderRoughCirclePng(opts: {
  widthPx?: number
  heightPx?: number
  strokeHex: string
  fillHex?: string
  roughness?: number
  seed?: number
}): string {
  const w = Math.max(100, Math.min(480, Math.round(opts.widthPx ?? 260)))
  const h = Math.max(70, Math.min(360, Math.round(opts.heightPx ?? 140)))
  const key = `circ:${w}:${h}:${opts.strokeHex}:${opts.fillHex || ''}:${opts.seed ?? 3}`
  const hit = roughCache.get(key)
  if (hit) return hit

  const gen = rough.generator()
  const el = gen.ellipse(w / 2, h / 2, w - 22, h - 22, {
    stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
    strokeWidth: 3.0,
    roughness: opts.roughness ?? 1.75,
    bowing: 1.4,
    fill: opts.fillHex ? `#${opts.fillHex.replace(/^#/, '')}` : undefined,
    fillStyle: 'hachure',
    hachureGap: 8,
    seed: opts.seed ?? 11
  })
  return renderDrawablesToPng(w, h, [{ drawable: el }], key)
}

/** Hand-drawn sketchy marker underline for headlines or pull-quotes. */
export function renderRoughUnderlinePng(opts: {
  widthPx?: number
  heightPx?: number
  strokeHex: string
  seed?: number
}): string {
  const w = Math.max(120, Math.min(640, Math.round(opts.widthPx ?? 420)))
  const h = Math.max(20, Math.min(48, Math.round(opts.heightPx ?? 28)))
  const key = `ul:${w}:${h}:${opts.strokeHex}:${opts.seed ?? 5}`
  const hit = roughCache.get(key)
  if (hit) return hit

  const gen = rough.generator()
  const line = gen.line(8, h * 0.55, w - 8, h * 0.45, {
    stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
    strokeWidth: 3.2,
    roughness: 1.5,
    bowing: 1.5,
    seed: opts.seed ?? 5
  })
  return renderDrawablesToPng(w, h, [{ drawable: line }], key)
}

/** Organic hand-drawn whiteboard connector arrow. */
export function renderRoughArrowPng(opts: {
  widthPx?: number
  heightPx?: number
  strokeHex: string
  seed?: number
}): string {
  const w = Math.max(56, Math.min(180, Math.round(opts.widthPx ?? 84)))
  const h = Math.max(36, Math.min(100, Math.round(opts.heightPx ?? 48)))
  const key = `arr:${w}:${h}:${opts.strokeHex}:${opts.seed ?? 9}`
  const hit = roughCache.get(key)
  if (hit) return hit

  const gen = rough.generator()
  const midY = h / 2
  const shaft = gen.line(6, midY, w - 12, midY, {
    stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
    strokeWidth: 2.8,
    roughness: 1.35,
    seed: opts.seed ?? 9
  })
  const head = gen.linearPath(
    [
      [w - 22, midY - 11],
      [w - 8, midY],
      [w - 22, midY + 11]
    ],
    {
      stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
      strokeWidth: 2.8,
      roughness: 1.15,
      seed: (opts.seed ?? 9) + 1
    }
  )
  return renderDrawablesToPng(w, h, [{ drawable: shaft }, { drawable: head }], key)
}

/** Hand-drawn hachure-filled bar for Whiteboard Sketchnote data charts. */
export function renderRoughBarPng(opts: {
  widthPx: number
  heightPx: number
  strokeHex: string
  fillHex: string
  seed?: number
}): string {
  const w = Math.max(48, Math.min(640, Math.round(opts.widthPx)))
  const h = Math.max(24, Math.min(120, Math.round(opts.heightPx)))
  const pad = 6
  const key = `bar:${w}:${h}:${opts.strokeHex}:${opts.fillHex}:${opts.seed ?? 13}`
  const hit = roughCache.get(key)
  if (hit) return hit

  const gen = rough.generator()
  const bar = gen.rectangle(pad, pad, w - pad * 2, h - pad * 2, {
    stroke: `#${opts.strokeHex.replace(/^#/, '')}`,
    strokeWidth: 2.2,
    fill: `#${opts.fillHex.replace(/^#/, '')}`,
    fillStyle: 'hachure',
    fillWeight: 2.2,
    hachureGap: 6,
    hachureAngle: -41,
    roughness: 1.3,
    seed: opts.seed ?? 13
  })
  return renderDrawablesToPng(w, h, [{ drawable: bar }], key)
}

/** Pure SVG hand-drawn causal process diagram for crisp vector embedding in PDF/HTML papers. */
export function renderRoughProcessSvg(
  steps: Array<{ stepTitle: string; detail?: string }>,
  opts?: { strokeHex?: string; accentHex?: string; fillHex?: string }
): string {
  const list = steps.slice(0, 4)
  if (list.length === 0) return ''
  const stroke = `#${(opts?.strokeHex || '1E293B').replace(/^#/, '')}`
  const accent = `#${(opts?.accentHex || '0F766E').replace(/^#/, '')}`
  const fill = `#${(opts?.fillHex || 'FEF9C3').replace(/^#/, '')}`
  const gen = rough.generator()
  const cardW = 190
  const cardH = 112
  const gap = 46
  const totalW = list.length * cardW + (list.length - 1) * gap + 32
  const totalH = cardH + 40
  const parts: string[] = []

  const esc = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')

  list.forEach((st, idx) => {
    const x = 16 + idx * (cardW + gap)
    const y = 20
    const box = gen.rectangle(x, y, cardW, cardH, {
      stroke: idx === list.length - 1 ? accent : stroke,
      strokeWidth: 2,
      fill: idx === list.length - 1 ? '#E0F2FE' : fill,
      fillStyle: 'hachure',
      hachureGap: 9,
      roughness: 1.35,
      seed: idx + 10
    })
    for (const p of gen.toPaths(box)) {
      parts.push(`<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="none" stroke-linecap="round"/>`)
    }
    parts.push(
      `<text x="${x + 14}" y="${y + 30}" font-family="Georgia, serif" font-size="13" font-weight="700" fill="${stroke}">${esc(st.stepTitle.slice(0, 26))}</text>`
    )
    const detail = String(st.detail || '').trim().slice(0, 88)
    const words = detail.split(/\s+/)
    const lines: string[] = []
    let cur = ''
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > 26 && cur) {
        lines.push(cur)
        cur = w
      } else {
        cur = (cur + ' ' + w).trim()
      }
      if (lines.length >= 3) break
    }
    if (cur && lines.length < 3) lines.push(cur)
    lines.forEach((ln, li) => {
      parts.push(
        `<text x="${x + 14}" y="${y + 52 + li * 16}" font-family="system-ui, sans-serif" font-size="11" fill="#334155">${esc(ln)}</text>`
      )
    })

    if (idx < list.length - 1) {
      const ax1 = x + cardW + 6
      const ax2 = x + cardW + gap - 8
      const ay = y + cardH / 2
      const shaft = gen.line(ax1, ay, ax2, ay, { stroke: accent, strokeWidth: 2.2, roughness: 1.2, seed: idx + 40 })
      const head = gen.linearPath(
        [
          [ax2 - 8, ay - 7],
          [ax2, ay],
          [ax2 - 8, ay + 7]
        ],
        { stroke: accent, strokeWidth: 2.2, roughness: 1.0, seed: idx + 50 }
      )
      for (const p of [...gen.toPaths(shaft), ...gen.toPaths(head)]) {
        parts.push(`<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="none" stroke-linecap="round"/>`)
      }
    }
  })

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">${parts.join('')}</svg>`
}

