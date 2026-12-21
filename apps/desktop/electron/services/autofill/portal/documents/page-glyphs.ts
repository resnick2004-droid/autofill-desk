/**
 * A page's text as shapes, for text recognition of a PDF whose text layer cannot be read
 * (document-reader.ts sends one here when its fonts carry no usable Unicode map: the bitmap fonts
 * of old LaTeX exports are Type 3 fonts whose map, where there is one, says U+FFFD for every
 * glyph). page-picture.ts walks the page's drawing instructions; this follows the text state
 * through them as pdf.js 6's own canvas does (`showText`, `showType3Text`, `paintChar`) and gives
 * each glyph's shape in page space:
 * - a Type 3 glyph is a small drawing of its own: its instructions come back with the glyph's
 *   place and page-picture.ts walks them like the page's. pdf.js has already turned a glyph's
 *   bitmap into a filled outline (`compileType3Glyph`); one too large for that stays an image mask;
 * - any other font's glyph is its outline, which pdf.js sends for every glyph shown when the file
 *   is opened with `disableFontFace` (openPicturePdf). A font the file does not embed has none and
 *   is not drawn, nor is vertical (CJK) text.
 * Outlines are filled black, with coverage measured on four lines per pixel row.
 */

export type Matrix = [number, number, number, number, number, number]

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** m1 × m2: apply m2 first, then m1 (pdf.js `Util.transform`). */
export function mul(m1: ArrayLike<number>, m2: ArrayLike<number>): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ]
}

/** A drawing-instruction list as pdf.js gives it (a page's, or a Type 3 glyph's). */
export interface OpList {
  fnArray: ArrayLike<number>
  argsArray: ArrayLike<unknown>
}

/** A filled shape in page space: closed polygons (x, y pairs) and their fill rule. */
export interface Outline {
  polygons: number[][]
  evenOdd: boolean
  /** Bounds in page space: x0, y0, x1, y1. */
  box: [number, number, number, number]
}

// pdf.js's path codes (`DrawOPS` in its source, not exported)
const MOVE_TO = 0
const LINE_TO = 1
const CURVE_TO = 2
const QUAD_TO = 3
const CLOSE = 4

/** Curves are cut into lines no farther than this from the curve (page units, 1/72 inch). */
const FLATNESS = 0.02

/** A path in pdf.js's packed form, through `m`, as polygons. null when the path holds a code this does not know. */
export function outlineOf(data: ArrayLike<number>, m: Matrix, evenOdd: boolean): Outline | null {
  const polygons: number[][] = []
  let poly: number[] | null = null
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  const tx = (x: number, y: number): number => m[0] * x + m[2] * y + m[4]
  const ty = (x: number, y: number): number => m[1] * x + m[3] * y + m[5]
  const current = (): number[] => {
    if (!poly) {
      poly = [tx(cx, cy), ty(cx, cy)]
      polygons.push(poly)
    }
    return poly
  }
  for (let i = 0; i < data.length; ) {
    const code = data[i++]
    if (code === MOVE_TO) {
      cx = sx = data[i++]
      cy = sy = data[i++]
      poly = null
      current()
    } else if (code === LINE_TO) {
      const p = current()
      cx = data[i++]
      cy = data[i++]
      p.push(tx(cx, cy), ty(cx, cy))
    } else if (code === CURVE_TO || code === QUAD_TO) {
      const p = current()
      const n = code === CURVE_TO ? 3 : 2
      const xs = [tx(cx, cy)]
      const ys = [ty(cx, cy)]
      for (let k = 0; k < n; k++) {
        const x = data[i++]
        const y = data[i++]
        xs.push(tx(x, y))
        ys.push(ty(x, y))
        cx = x
        cy = y
      }
      // Wang's bound: this many lines keep within FLATNESS of the curve
      let d = 0
      for (let k = 0; k + 2 < xs.length; k++) d = Math.max(d, Math.hypot(xs[k] - 2 * xs[k + 1] + xs[k + 2], ys[k] - 2 * ys[k + 1] + ys[k + 2]))
      const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(((n * (n - 1)) / 8) * (d / FLATNESS)))))
      for (let s = 1; s <= steps; s++) {
        const t = s / steps
        const u = 1 - t
        if (n === 3) {
          const a = u * u * u
          const b = 3 * u * u * t
          const c = 3 * u * t * t
          const e = t * t * t
          p.push(a * xs[0] + b * xs[1] + c * xs[2] + e * xs[3], a * ys[0] + b * ys[1] + c * ys[2] + e * ys[3])
        } else {
          const a = u * u
          const b = 2 * u * t
          const c = t * t
          p.push(a * xs[0] + b * xs[1] + c * xs[2], a * ys[0] + b * ys[1] + c * ys[2])
        }
      }
    } else if (code === CLOSE) {
      // The next segment starts a new shape at this one's start
      poly = null
      cx = sx
      cy = sy
    } else return null
  }
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const kept = polygons.filter((p) => p.length >= 6)
  for (const p of kept) {
    for (let k = 0; k < p.length; k += 2) {
      x0 = Math.min(x0, p[k])
      x1 = Math.max(x1, p[k])
      y0 = Math.min(y0, p[k + 1])
      y1 = Math.max(y1, p[k + 1])
    }
  }
  if (kept.length === 0 || !Number.isFinite(x0 + y0 + x1 + y1)) return null
  return { polygons: kept, evenOdd, box: [x0, y0, x1, y1] }
}

/** Sample lines per pixel row: the coverage of a pixel is measured on this many lines through it. */
const SUB_ROWS = 4

/** Fills `o` (page space, carried to the picture by `m`) black onto a grey picture (0 = black). */
export function fillOutline(out: Uint8Array, W: number, H: number, o: Outline, m: Matrix): void {
  const edges: number[] = [] // x0, y0, x1, y1, winding: five numbers an edge
  let top = Infinity
  let bottom = -Infinity
  let left = Infinity
  let right = -Infinity
  for (const p of o.polygons) {
    const n = p.length / 2
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n
      const ax = m[0] * p[2 * k] + m[2] * p[2 * k + 1] + m[4]
      const ay = m[1] * p[2 * k] + m[3] * p[2 * k + 1] + m[5]
      const bx = m[0] * p[2 * j] + m[2] * p[2 * j + 1] + m[4]
      const by = m[1] * p[2 * j] + m[3] * p[2 * j + 1] + m[5]
      left = Math.min(left, ax)
      right = Math.max(right, ax)
      if (ay === by) continue
      edges.push(ax, ay, bx, by, by > ay ? 1 : -1)
      top = Math.min(top, ay, by)
      bottom = Math.max(bottom, ay, by)
    }
  }
  const X0 = Math.max(0, Math.floor(left))
  const X1 = Math.min(W, Math.ceil(right))
  const Y0 = Math.max(0, Math.floor(top))
  const Y1 = Math.min(H, Math.ceil(bottom))
  if (X1 <= X0 || Y1 <= Y0 || edges.length === 0) return
  const cover = new Float32Array(X1 - X0)
  const cross: number[] = []
  const order: number[] = []
  for (let Y = Y0; Y < Y1; Y++) {
    cover.fill(0)
    let any = false
    for (let s = 0; s < SUB_ROWS; s++) {
      const sy = Y + (s + 0.5) / SUB_ROWS
      cross.length = 0
      for (let e = 0; e < edges.length; e += 5) {
        const ay = edges[e + 1]
        const by = edges[e + 3]
        if ((sy < ay) === (sy < by)) continue
        const ax = edges[e]
        cross.push(ax + ((sy - ay) / (by - ay)) * (edges[e + 2] - ax), edges[e + 4])
      }
      if (cross.length < 4) continue
      order.length = 0
      for (let c = 0; c < cross.length; c += 2) order.push(c)
      order.sort((a, b) => cross[a] - cross[b])
      let winding = 0
      for (let k = 0; k + 1 < order.length; k++) {
        winding += cross[order[k] + 1]
        const inside = o.evenOdd ? (winding & 1) !== 0 : winding !== 0
        if (!inside) continue
        const xa = Math.max(X0, cross[order[k]])
        const xb = Math.min(X1, cross[order[k + 1]])
        if (xb <= xa) continue
        any = true
        // Each pixel the span crosses gets the part of it the span covers, on this sample line
        for (let X = Math.floor(xa); X < xb; X++) cover[X - X0] += (Math.min(xb, X + 1) - Math.max(xa, X)) / SUB_ROWS
      }
    }
    if (!any) continue
    const row = Y * W
    for (let X = X0; X < X1; X++) {
      const c = cover[X - X0]
      if (c <= 0) continue
      const g = 255 * (1 - Math.min(1, c))
      if (g < out[row + X]) out[row + X] = g
    }
  }
}

/** The parts of pdf.js's font object (`FontFaceObject`) read here. */
export interface PdfFont {
  isType3Font?: boolean
  fontMatrix?: ArrayLike<number>
  loadedName?: string
  vertical?: boolean
  missingFile?: boolean
  isInvalidPDFjsFont?: boolean
  charProcOperatorList?: Map<string, OpList> | Record<string, OpList>
}

/** The parts of a glyph in a showText instruction read here. */
interface PdfGlyph {
  width?: number
  isSpace?: boolean
  isInFont?: boolean
  fontChar?: string
  operatorListId?: string
  accent?: { fontChar?: string; offset?: { x: number; y: number } } | null
}

/** Text state (PDF 32000 §9.3), saved and restored with the rest of the graphics state as pdf.js's canvas does. */
export interface TextState {
  font: PdfFont | null
  size: number
  /** -1 when the font size was given negative (pdf.js `fontDirection`). */
  dir: number
  fontMatrix: ArrayLike<number>
  charSpacing: number
  wordSpacing: number
  /** Horizontal scaling as a fraction (Tz / 100). */
  hScale: number
  leading: number
  rise: number
  mode: number
  textMatrix: Matrix | null
  x: number
  y: number
  lineX: number
  lineY: number
}

const DEFAULT_FONT_MATRIX = [0.001, 0, 0, 0.001, 0, 0]

export function newTextState(): TextState {
  return {
    font: null,
    size: 0,
    dir: 1,
    fontMatrix: DEFAULT_FONT_MATRIX,
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 1,
    leading: 0,
    rise: 0,
    mode: 0,
    textMatrix: null,
    x: 0,
    y: 0,
    lineX: 0,
    lineY: 0
  }
}

export function setFont(ts: TextState, font: PdfFont | null, size: number): void {
  ts.font = font
  ts.fontMatrix = font?.fontMatrix && font.fontMatrix.length >= 6 ? font.fontMatrix : DEFAULT_FONT_MATRIX
  ts.dir = size < 0 ? -1 : 1
  ts.size = Math.abs(size)
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function moveText(ts: TextState, x: number, y: number): void {
  ts.x = ts.lineX += x
  ts.y = ts.lineY += y
}

/**
 * Applies a text-state instruction (everything but setFont and showText). false when `fn` is not one.
 * `OPS` is pdf.js's instruction table.
 */
export function applyTextOp(ts: TextState, fn: number, args: unknown[] | null, OPS: Record<string, number>): boolean {
  const a = args ?? []
  switch (fn) {
    case OPS.beginText:
      ts.textMatrix = null
      ts.x = ts.lineX = 0
      ts.y = ts.lineY = 0
      return true
    case OPS.setCharSpacing:
      ts.charSpacing = num(a[0])
      return true
    case OPS.setWordSpacing:
      ts.wordSpacing = num(a[0])
      return true
    case OPS.setHScale:
      ts.hScale = num(a[0]) / 100
      return true
    case OPS.setLeading:
      ts.leading = -num(a[0])
      return true
    case OPS.setTextRise:
      ts.rise = num(a[0])
      return true
    case OPS.setTextRenderingMode:
      ts.mode = num(a[0])
      return true
    case OPS.moveText:
      moveText(ts, num(a[0]), num(a[1]))
      return true
    case OPS.setLeadingMoveText:
      ts.leading = num(a[1])
      moveText(ts, num(a[0]), num(a[1]))
      return true
    case OPS.nextLine:
      moveText(ts, 0, ts.leading)
      return true
    case OPS.setTextMatrix: {
      // pdf.js 6 packs the six numbers in one array; earlier versions passed them one by one
      const m = a.length === 1 && a[0] && typeof (a[0] as ArrayLike<number>).length === 'number' ? (a[0] as ArrayLike<number>) : (a as number[])
      if (m.length >= 6) ts.textMatrix = [num(m[0]), num(m[1]), num(m[2]), num(m[3]), num(m[4]), num(m[5])]
      ts.x = ts.lineX = 0
      ts.y = ts.lineY = 0
      return true
    }
    default:
      return false
  }
}

/** Text rendering modes that paint nothing: 3 invisible, 7 clip only (PDF 32000 Table 106). */
const INVISIBLE = 3
const CLIP_ONLY = 7

/** A Type 3 glyph's own drawing and the place it is drawn at (glyph space → page space). */
export interface GlyphDrawing {
  list: OpList
  m: Matrix
}

function charProc(font: PdfFont, id: string | undefined): OpList | null {
  const procs = font.charProcOperatorList
  if (!procs || id === undefined) return null
  const list = procs instanceof Map ? procs.get(id) : procs[id]
  return list && list.fnArray ? list : null
}

/**
 * Places the glyphs of one showText instruction and moves the text position past them, as pdf.js's
 * canvas does. Outline fonts' glyphs are added to `outlines`; Type 3 glyphs' drawings come back to
 * be walked. `pathOf` gives a glyph outline pdf.js sent (`<loadedName>_path_<fontChar>`), or null.
 */
export function showGlyphs(
  ts: TextState,
  glyphs: unknown,
  ctm: Matrix,
  pathOf: (id: string) => ArrayLike<number> | null,
  outlines: Outline[]
): GlyphDrawing[] {
  const font = ts.font
  if (!font || ts.size === 0 || !Array.isArray(glyphs)) return []
  const fm = ts.fontMatrix
  const hs = ts.hScale * ts.dir
  const base = mul(mul(ctm, ts.textMatrix ?? IDENTITY), [1, 0, 0, 1, ts.x, ts.y + ts.rise])
  const drawings: GlyphDrawing[] = []
  if (font.isType3Font) {
    // pdf.js paints a Type 3 glyph whatever the mode but invisible
    const visible = ts.mode !== INVISIBLE
    const at = mul(base, [hs, 0, 0, ts.dir, 0, 0])
    let x = 0
    for (const g of glyphs as Array<number | PdfGlyph | null>) {
      if (typeof g === 'number') {
        x += (-g * ts.size) / 1000
        continue
      }
      if (!g || typeof g !== 'object') continue
      const list = charProc(font, g.operatorListId)
      if (list && visible) drawings.push({ list, m: mul(mul(at, [ts.size, 0, 0, ts.size, x, 0]), fm) })
      x += num(g.width) * num(fm[0]) * ts.size + ((g.isSpace ? ts.wordSpacing : 0) + ts.charSpacing) * ts.dir
    }
    ts.x += x * hs
    return drawings
  }
  // Vertical text moves down the page, not along it: it is not drawn and its position not followed
  if (font.vertical) return drawings
  const visible = ts.mode !== INVISIBLE && ts.mode !== CLIP_ONLY && !font.missingFile && !font.isInvalidPDFjsFont
  const at = mul(base, [hs, 0, 0, ts.dir > 0 ? -1 : 1, 0, 0])
  const draw = (fontChar: string | undefined, gx: number, gy: number): void => {
    if (fontChar === undefined || !font.loadedName) return
    const path = pathOf(`${font.loadedName}_path_${fontChar}`)
    if (!path) return
    const o = outlineOf(path, mul(at, [ts.size, 0, 0, -ts.size, gx, gy]), false)
    if (o) outlines.push(o)
  }
  let x = 0
  for (const g of glyphs as Array<number | PdfGlyph | null>) {
    if (typeof g === 'number') {
      x += (-g * ts.size) / 1000
      continue
    }
    if (!g || typeof g !== 'object') continue
    if (visible && g.isInFont) {
      draw(g.fontChar, x, 0)
      if (g.accent?.fontChar && g.accent.offset) draw(g.accent.fontChar, x + ts.size * g.accent.offset.x, -ts.size * g.accent.offset.y)
    }
    x += num(g.width) * ts.size * num(fm[0]) + ((g.isSpace ? ts.wordSpacing : 0) + ts.charSpacing) * ts.dir
  }
  ts.x += x * hs
  return drawings
}
