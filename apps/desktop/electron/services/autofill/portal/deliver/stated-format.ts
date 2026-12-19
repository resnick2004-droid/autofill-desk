import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import { withRateLimitPause } from '../../rate-limit'

/**
 * Stated format (plan B9): the typed format part of an assignment's requirement list — line
 * spacing, type size and face, margins, length in pages / words / slides / minutes, the file type
 * to hand in, the citation style and a title page — as the instructions state it.
 *
 * Read by the model, never by matching words (AGENTS.md engineering rule 1): ONE small structured
 * call, made only when the requirement list (spec-coverage.ts) holds format lines, fed only the
 * list's format and student-step lines. Its request is built from those lines alone, so it is
 * replayable and keeps every saved requirement reply valid (eval/llm-tap.ts). No reply, an empty
 * reply or any failure → nothing stated → today's defaults everywhere.
 *
 * Then: the Word file is built in the stated layout (deliverable-engine.ts `buildDocxBuffer`), the
 * writer gets a length target computed from a stated page count (`wordsPerPage`), and the built
 * file itself is checked against every typed field (file-format-check.ts).
 *
 * Pure except `extractStatedFormat` (one model call, cached by request hash in the app's folder).
 */

// ── Structure ───────────────────────────────────────────────────────────────────────────────────

/** Inclusive bounds; one bound may be absent ("at least 3 pages" = { min: 3 }). */
export interface NumberRange {
  min?: number
  max?: number
}

/** File types an instruction may ask the work to be handed in as. */
export const STATED_FILE_TYPES = ['pdf', 'docx', 'doc', 'pptx', 'ppt', 'odt', 'rtf', 'txt', 'google-docs', 'google-slides'] as const
export type StatedFileType = (typeof STATED_FILE_TYPES)[number]

/** The typed fields, as the model names them. */
export const STATED_FORMAT_FIELDS = [
  'line-spacing',
  'font-size',
  'font-family',
  'margins',
  'pages',
  'words',
  'slides',
  'minutes',
  'file-type',
  'citation-style',
  'title-page'
] as const
export type StatedFormatField = (typeof STATED_FORMAT_FIELDS)[number]

export interface StatedFormat {
  /** Multiple of single spacing: 1 single, 1.5, 2 double. A range = either is fine ("1.5 or double"). */
  lineSpacing?: NumberRange
  /** Points (body text). */
  fontSizePt?: NumberRange
  /** Accepted type faces, in the instructions' order; `standard` = "a standard font", none named. */
  fontFamily?: string[]
  /** Inches, every side. */
  marginsIn?: NumberRange
  pages?: NumberRange
  words?: NumberRange
  slides?: NumberRange
  /** Speaking time of a presentation or recording. */
  minutes?: NumberRange
  fileType?: StatedFileType
  /** As written by the instructions, short ("APA", "MLA 9", "Chicago"). */
  citationStyle?: string
  /** true = a separate title page is asked for; false = asked NOT to include one. */
  titlePage?: boolean
  /** Requirement ids (R1…) each field was read from: decides which coverage items the file check decides. */
  from?: Partial<Record<StatedFormatField, string[]>>
}

export const STANDARD_FONT = 'standard'

/** True when nothing is stated (absent, empty, or only the `from` map). */
export function isNothingStated(f: StatedFormat | null | undefined): boolean {
  if (!f) return true
  return Object.keys(f).every((k) => k === 'from')
}

// ── The model call ──────────────────────────────────────────────────────────────────────────────

const STATED_FORMAT_VERSION = 'stated-format-v1'
const CACHE_FILE = 'stated-format-cache.json'
const MAX_CACHE_ENTRIES = 80

export const STATED_FORMAT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    stated: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          requirementId: { type: Type.STRING },
          field: { type: Type.STRING, enum: [...STATED_FORMAT_FIELDS] },
          min: { type: Type.NUMBER },
          max: { type: Type.NUMBER },
          unit: { type: Type.STRING },
          text: { type: Type.STRING },
          flag: { type: Type.BOOLEAN }
        },
        required: ['requirementId', 'field']
      }
    }
  },
  required: ['stated']
}

export const STATED_FORMAT_SYSTEM = [
  "You read the format an instructor states for an assignment's file, from a numbered list of requirement lines.",
  'Return one entry per field a line states, with the id of the line it comes from. Fields:',
  '- "line-spacing": min/max as a multiple of single spacing (single 1, one-and-a-half 1.5, double 2). "1.5 or double" = min 1.5, max 2.',
  '- "font-size": min/max in points.',
  '- "font-family": "text" = the typeface named. Several allowed faces = one entry each. If the line asks only for a standard or common font without naming one, "text" = "standard".',
  '- "margins": min/max in inches ("unit" = the unit the line uses: in, cm, mm, pt).',
  '- "pages", "words", "slides", "minutes": min/max of the length asked. One number = min and max both that number; "at least N" = min only; "no more than N" = max only; half a page = 0.5.',
  '- "file-type": "text" = the file type the work must be handed in as (pdf, docx, pptx, google-docs …).',
  '- "citation-style": "text" = the style named (APA, MLA, Chicago …).',
  '- "title-page": "flag" true when a separate title or cover page is required, false when told not to include one.',
  'Only what a line states for this assignment\'s own file. Never add defaults, never guess, and leave out everything else (content, deadlines, where to submit). No stated format = an empty list.',
  'Return strict JSON matching the schema.'
].join('\n')

export interface StatedFormatLine {
  id: string
  text: string
  kind: string
}

/** The format call's prompt: the format and student-step lines of the requirement list, nothing else. */
export function buildStatedFormatPrompt(lines: StatedFormatLine[]): string {
  return [
    '<requirements>',
    ...lines.map((l) => `${l.id}. [${l.kind}] ${l.text.replace(/\s+/g, ' ').trim()}`),
    '</requirements>',
    '',
    'List the stated format now.'
  ].join('\n')
}

/**
 * Lines the format call reads: the list's format lines and its student-step lines (a hand-in file
 * type is sometimes filed as a step). None when the list has no format line: no call is made.
 */
export function statedFormatLines(requirements: StatedFormatLine[]): StatedFormatLine[] {
  if (!requirements.some((r) => r.kind === 'format')) return []
  return requirements.filter((r) => r.kind === 'format' || r.kind === 'logistics')
}

type EndpointOverride = LlmJsonRequest['endpointOverride']

export interface StatedFormatDeps {
  apiKey: string
  backupApiKey?: string
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  onRateLimitWait?: (remainingSec: number) => void
  endpointOverride?: EndpointOverride
  /** Directory for the reply cache (the app's userData folder). */
  cacheDir: string
}

function readCache(cacheDir: string): Record<string, { raw: unknown; createdAt: number }> {
  try {
    const p = join(cacheDir, CACHE_FILE)
    if (!existsSync(p)) return {}
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as { version?: number; entries?: Record<string, { raw: unknown; createdAt: number }> }
    return parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {}
  } catch {
    return {}
  }
}

function writeCache(cacheDir: string, entries: Record<string, { raw: unknown; createdAt: number }>): void {
  try {
    mkdirSync(cacheDir, { recursive: true })
    const keys = Object.keys(entries).sort((a, b) => entries[b].createdAt - entries[a].createdAt)
    for (const k of keys.slice(MAX_CACHE_ENTRIES)) delete entries[k]
    const p = join(cacheDir, CACHE_FILE)
    writeFileSync(`${p}.tmp`, JSON.stringify({ version: 1, entries }, null, 2), 'utf8')
    renameSync(`${p}.tmp`, p)
  } catch {
    // Cache is an optimization only
  }
}

/**
 * The stated format of a requirement list: one model call (cached), only when the list has format
 * lines. Never throws; null when nothing is stated, the call fails or the run is cancelled.
 */
export async function extractStatedFormat(deps: StatedFormatDeps, requirements: StatedFormatLine[]): Promise<StatedFormat | null> {
  const lines = statedFormatLines(requirements)
  if (lines.length === 0 || deps.signal.aborted) return null
  const promptText = buildStatedFormatPrompt(lines)
  const key = createHash('sha256').update(`${STATED_FORMAT_VERSION}\n${promptText}`).digest('hex').slice(0, 32)
  const ids = lines.map((l) => l.id)
  try {
    const cache = readCache(deps.cacheDir)
    let raw: unknown = cache[key]?.raw
    if (raw === undefined) {
      if (isMockSolverEnabled() || !deps.apiKey.trim()) return null
      const res = await withRateLimitPause(
        () =>
          generateStructuredJson({
            apiKey: deps.apiKey,
            backupApiKey: deps.backupApiKey,
            tier: 'turbo',
            taskRole: 'scan',
            systemInstruction: STATED_FORMAT_SYSTEM,
            promptText,
            geminiSchema: STATED_FORMAT_SCHEMA,
            thinkingLevel: 'LOW',
            maxOutputTokens: 2048,
            signal: deps.signal,
            endpointOverride: deps.endpointOverride
          }),
        deps.signal,
        { onWait: (sec) => deps.onRateLimitWait?.(sec) }
      )
      raw = parseSolverJsonWithRepair(res.text).parsed
      if (!raw || typeof raw !== 'object') {
        deps.onLog?.('warn', '[Format] The stated format could not be read from the model reply — using the default layout')
        return null
      }
      cache[key] = { raw, createdAt: Date.now() }
      writeCache(deps.cacheDir, cache)
    }
    const format = normalizeStatedFormat(raw, ids)
    if (isNothingStated(format)) {
      deps.onLog?.('info', '[Format] The instructions state no file format — using the default layout')
      return null
    }
    deps.onLog?.('info', `[Format] Stated format: ${describeStatedFormat(format)}`)
    return format
  } catch (err) {
    if (!deps.signal.aborted) {
      deps.onLog?.('warn', `[Format] Reading the stated format failed (${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}) — using the default layout`)
    }
    return null
  }
}

// ── Normalisation (pure) ────────────────────────────────────────────────────────────────────────

const LIMITS: Record<'lineSpacing' | 'fontSizePt' | 'marginsIn' | 'pages' | 'words' | 'slides' | 'minutes', [number, number]> = {
  lineSpacing: [1, 3],
  fontSizePt: [6, 32],
  marginsIn: [0.25, 3],
  pages: [0.25, 200],
  words: [10, 50_000],
  slides: [1, 200],
  minutes: [0.25, 300]
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string') {
    const n = parseFloat(v.replace(',', '.'))
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

/** Line spacing given as Word's 240ths (480) or a percentage (200) → a multiple of single. */
function spacingValue(v: number): number | undefined {
  if (v <= 3) return v
  if (v >= 240 && v % 120 === 0) return v / 240
  if (v >= 100 && v <= 300) return v / 100
  return undefined
}

/** A length in the given unit → inches. A bare value over 3 is read as centimetres. */
function marginValue(v: number, unit: string): number | undefined {
  const u = unit.toLowerCase().replace(/[^a-z]/g, '')
  if (u === 'cm' || u.startsWith('centim')) return v / 2.54
  if (u === 'mm' || u.startsWith('millim')) return v / 25.4
  if (u === 'pt' || u.startsWith('point')) return v / 72
  if (!u && v > 3 && v <= 8) return v / 2.54
  return v
}

function fontSizeValue(v: number, unit: string): number | undefined {
  const u = unit.toLowerCase().replace(/[^a-z]/g, '')
  if (u === 'px') return v * 0.75
  return v
}

const round2 = (n: number): number => Math.round(n * 100) / 100

function rangeOf(
  entries: Array<Record<string, unknown>>,
  key: keyof typeof LIMITS,
  convert: (v: number, unit: string) => number | undefined = (v) => v
): NumberRange | undefined {
  const [lo, hi] = LIMITS[key]
  let min: number | undefined
  let max: number | undefined
  for (const e of entries) {
    const unit = String(e.unit ?? '')
    const conv = (raw: unknown): number | undefined => {
      const n = num(raw)
      if (n === undefined || n <= 0) return undefined
      const c = convert(n, unit)
      return c !== undefined && c >= lo && c <= hi ? round2(c) : undefined
    }
    const a = conv(e.min)
    const b = conv(e.max)
    // Several lines stating one field: the tightest common window
    if (a !== undefined) min = min === undefined ? a : Math.max(min, a)
    if (b !== undefined) max = max === undefined ? b : Math.min(max, b)
  }
  if (min === undefined && max === undefined) return undefined
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min]
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
}

/** File type names as the model may write them → one canonical type (identifiers, not instruction words). */
const FILE_TYPE_ALIASES: Record<string, StatedFileType> = {
  pdf: 'pdf',
  docx: 'docx',
  doc: 'doc',
  word: 'docx',
  msword: 'docx',
  microsoftword: 'docx',
  pptx: 'pptx',
  ppt: 'ppt',
  powerpoint: 'pptx',
  microsoftpowerpoint: 'pptx',
  odt: 'odt',
  rtf: 'rtf',
  txt: 'txt',
  googledocs: 'google-docs',
  googledoc: 'google-docs',
  googleslides: 'google-slides'
}

function fileTypeOf(text: unknown): StatedFileType | undefined {
  const k = String(text ?? '').toLowerCase().replace(/^\./, '').replace(/[^a-z]/g, '')
  return FILE_TYPE_ALIASES[k]
}

/** File types the app builds itself (a Word file, a slide deck). */
const BUILT_TYPES: ReadonlySet<StatedFileType> = new Set<StatedFileType>(['docx', 'doc', 'pptx', 'ppt'])

/**
 * The portal's allowed file types for a file hand-in (course data, `handInFileTypes`) as a stated
 * file type, the same fact "submit it as a PDF" in the instructions is: only when the instructions
 * name no file type and the portal takes none of the types the app builds (then the first type it
 * takes that is known here, e.g. only PDF → `fileType: 'pdf'`, which the file check turns into a
 * convert-file step). Otherwise the format comes back unchanged: nothing stated stays nothing stated.
 */
export function withHandInFileTypes(f: StatedFormat | null | undefined, allowed: readonly string[] | null | undefined): StatedFormat | undefined {
  const given = f ?? undefined
  if (!allowed?.length || given?.fileType) return given
  const known = allowed.map((t) => FILE_TYPE_ALIASES[String(t).toLowerCase()]).filter((t): t is StatedFileType => Boolean(t))
  if (known.length === 0 || known.some((t) => BUILT_TYPES.has(t))) return given
  return { ...(given ?? {}), fileType: known[0] }
}

function cleanName(text: unknown, max: number): string {
  return String(text ?? '')
    .replace(/[^\p{L}\p{N} .&+-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/**
 * The model's reply → a StatedFormat. Drops unknown fields, entries naming no listed requirement,
 * values out of a sane range; converts units; folds several lines of one field into one window.
 * Pure. `knownIds`: the requirement ids the call was fed (empty = accept any id).
 */
export function normalizeStatedFormat(raw: unknown, knownIds: string[] = []): StatedFormat {
  const list = raw && typeof raw === 'object' ? (raw as { stated?: unknown }).stated : null
  if (!Array.isArray(list)) return {}
  const known = new Set(knownIds)
  const byField = new Map<StatedFormatField, Array<Record<string, unknown>>>()
  for (const e of list) {
    if (!e || typeof e !== 'object') continue
    const entry = e as Record<string, unknown>
    const field = String(entry.field ?? '').trim().toLowerCase() as StatedFormatField
    if (!STATED_FORMAT_FIELDS.includes(field)) continue
    const id = String(entry.requirementId ?? '').trim()
    if (known.size > 0 && !known.has(id)) continue
    byField.set(field, [...(byField.get(field) ?? []), entry])
  }
  const out: StatedFormat = {}
  const from: Partial<Record<StatedFormatField, string[]>> = {}
  const use = (field: StatedFormatField, entries: Array<Record<string, unknown>>): void => {
    from[field] = [...new Set(entries.map((e) => String(e.requirementId ?? '').trim()).filter(Boolean))]
  }
  const ranged: Array<[StatedFormatField, keyof typeof LIMITS, ((v: number, u: string) => number | undefined)?]> = [
    ['line-spacing', 'lineSpacing', (v) => spacingValue(v)],
    ['font-size', 'fontSizePt', fontSizeValue],
    ['margins', 'marginsIn', marginValue],
    ['pages', 'pages'],
    ['words', 'words'],
    ['slides', 'slides'],
    ['minutes', 'minutes']
  ]
  for (const [field, key, convert] of ranged) {
    const entries = byField.get(field) ?? []
    const r = entries.length ? rangeOf(entries, key, convert) : undefined
    if (!r) continue
    if (key === 'words' || key === 'slides') {
      if (r.min !== undefined) r.min = Math.round(r.min)
      if (r.max !== undefined) r.max = Math.round(r.max)
    }
    out[key] = r
    use(field, entries)
  }
  const fonts = (byField.get('font-family') ?? [])
    .map((e) => ({ e, name: cleanName(e.text, 40) }))
    .filter((x) => x.name.length >= 2)
  if (fonts.length) {
    const names: string[] = []
    for (const { name } of fonts) {
      const n = name.toLowerCase() === STANDARD_FONT ? STANDARD_FONT : name
      if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n)
    }
    out.fontFamily = names.slice(0, 4)
    use('font-family', fonts.map((x) => x.e))
  }
  const types = (byField.get('file-type') ?? []).map((e) => ({ e, t: fileTypeOf(e.text) })).filter((x) => x.t)
  if (types.length) {
    out.fileType = types[0].t
    use('file-type', types.map((x) => x.e))
  }
  const styles = (byField.get('citation-style') ?? []).map((e) => ({ e, s: cleanName(e.text, 30) })).filter((x) => x.s.length >= 2)
  if (styles.length) {
    out.citationStyle = styles[0].s
    use('citation-style', styles.map((x) => x.e))
  }
  const title = (byField.get('title-page') ?? []).filter((e) => typeof e.flag === 'boolean')
  if (title.length) {
    out.titlePage = title.some((e) => e.flag === true)
    use('title-page', title)
  }
  if (Object.keys(from).length) out.from = from
  return out
}

/** One plain line for the log ("double spaced · 12 pt · Times New Roman · 3–4 pages · hand in as PDF"). */
export function describeStatedFormat(f: StatedFormat): string {
  const parts: string[] = []
  const r = (x: NumberRange, unit: string): string =>
    x.min !== undefined && x.max !== undefined ? (x.min === x.max ? `${x.min} ${unit}` : `${x.min}–${x.max} ${unit}`) : x.min !== undefined ? `at least ${x.min} ${unit}` : `at most ${x.max} ${unit}`
  if (f.lineSpacing) parts.push(`line spacing ${r(f.lineSpacing, '').trim()}`)
  if (f.fontSizePt) parts.push(r(f.fontSizePt, 'pt'))
  if (f.fontFamily?.length) parts.push(f.fontFamily.join(' or '))
  if (f.marginsIn) parts.push(`margins ${r(f.marginsIn, 'in')}`)
  if (f.pages) parts.push(r(f.pages, 'pages'))
  if (f.words) parts.push(r(f.words, 'words'))
  if (f.slides) parts.push(r(f.slides, 'slides'))
  if (f.minutes) parts.push(r(f.minutes, 'min'))
  if (f.fileType) parts.push(`hand in as ${f.fileType}`)
  if (f.citationStyle) parts.push(`${f.citationStyle} citations`)
  if (f.titlePage !== undefined) parts.push(f.titlePage ? 'title page' : 'no title page')
  return parts.join(' · ') || 'nothing stated'
}

// ── Word layout and words per page (pure) ───────────────────────────────────────────────────────

/** The Word file's layout today, when nothing is stated (deliverable-engine.ts `buildDocxBuffer`). */
export const DEFAULT_DOCX_LAYOUT = {
  bodyFont: 'Georgia',
  headingFont: 'Calibri',
  /** Half-points: 22 = 11 pt. */
  bodySz: 22,
  /** Word line units (240 = single): 320 ≈ 1.33. */
  bodyLine: 320,
  marginTwips: 1440
} as const

/** The type face a "standard font" request is met with: the most common academic default. */
export const STANDARD_FONT_FACE = 'Times New Roman'

export interface DocxLayout {
  /** Something is stated that changes the Word file (false = today's file, byte for byte). */
  stated: boolean
  /** Every run (not code) in this face; null = today's faces (Georgia body, Calibri headings). */
  font: string | null
  /** Every run at this size (half-points); null = today's sizes. */
  sz: number | null
  /** Every paragraph at this line (240ths), no space before or after, first-line indent on prose; null = today's. */
  line: number | null
  /** Page margins, twips. */
  marginTwips: number
  titlePage: boolean
}

/** A value inside a stated window: the upper bound when both are given ("1.5 or double" → double). */
function pick(r: NumberRange | undefined): number | undefined {
  if (!r) return undefined
  return r.max ?? r.min
}

/** The Word layout a stated format asks for; today's layout field by field where nothing is stated. */
export function docxLayoutFor(f: StatedFormat | null | undefined): DocxLayout {
  const spacing = pick(f?.lineSpacing)
  const size = f?.fontSizePt ? (f.fontSizePt.min !== undefined && f.fontSizePt.max !== undefined ? f.fontSizePt.min : pick(f.fontSizePt)) : undefined
  const margins = f?.marginsIn ? (f.marginsIn.min !== undefined && f.marginsIn.max !== undefined ? f.marginsIn.min : pick(f.marginsIn)) : undefined
  const face = f?.fontFamily?.[0]
  const font = face ? (face === STANDARD_FONT ? STANDARD_FONT_FACE : face) : null
  const layout: DocxLayout = {
    stated: false,
    font,
    sz: size !== undefined ? Math.round(size * 2) : null,
    line: spacing !== undefined ? Math.round(spacing * 240) : null,
    marginTwips: margins !== undefined ? Math.round(margins * 1440) : DEFAULT_DOCX_LAYOUT.marginTwips,
    titlePage: f?.titlePage === true
  }
  layout.stated = layout.font !== null || layout.sz !== null || layout.line !== null || layout.marginTwips !== DEFAULT_DOCX_LAYOUT.marginTwips || layout.titlePage
  return layout
}

/**
 * Average glyph width of running English text, in ems, per face: measured by typesetting 563 words
 * of academic prose with each face's own TrueType advance widths (Times New Roman 0.398, Arial
 * 0.440, Georgia 0.438; docs/decisions.md 2026-12-12). Calibri and Cambria from their published
 * metrics. Unknown faces take the middle value.
 */
const CHAR_EM: Record<string, number> = {
  'times new roman': 0.4,
  times: 0.4,
  georgia: 0.44,
  arial: 0.44,
  helvetica: 0.44,
  calibri: 0.41,
  cambria: 0.43,
  garamond: 0.38,
  verdana: 0.5,
  'courier new': 0.6
}
const DEFAULT_CHAR_EM = 0.43
/** Characters per word, space included (the same 563 words: 6.2). */
const CHARS_PER_WORD = 6.2
/** One line of single spacing, in ems (the faces' own line height: 1.11–1.15). */
const SINGLE_LINE_EM = 1.15
/**
 * Share of the page's lines that carry full text: paragraph last lines, first-line indents and
 * section headings. Typesetting the sample paragraphs gave 0.89 with no headings; a heading every
 * two or three paragraphs takes it to about 0.85.
 */
const FILL = 0.85
const PAGE_W_IN = 8.5
const PAGE_H_IN = 11

export interface PageLayout {
  font: string
  sizePt: number
  /** Multiple of single spacing. */
  spacing: number
  marginIn: number
}

/**
 * Words on one full US Letter page of running text:
 *   lines/page  = floor(text height pt ÷ (size × 1.15 × spacing))
 *   words/line  = text width pt ÷ (size × glyph width em) ÷ 6.2 characters a word
 *   words/page  = lines/page × words/line × 0.85
 * Times New Roman 12 pt, double spaced, 1 in margins → about 310 (simulated 322, commonly quoted
 * 275–300). Pure.
 */
export function wordsPerPage(p: PageLayout): number {
  const widthPt = (PAGE_W_IN - 2 * p.marginIn) * 72
  const heightPt = (PAGE_H_IN - 2 * p.marginIn) * 72
  const em = CHAR_EM[p.font.toLowerCase()] ?? DEFAULT_CHAR_EM
  const linesPerPage = Math.max(1, Math.floor(heightPt / (p.sizePt * SINGLE_LINE_EM * p.spacing)))
  const wordsPerLine = widthPt / (p.sizePt * em) / CHARS_PER_WORD
  return Math.max(1, Math.round(linesPerPage * wordsPerLine * FILL))
}

/** The page layout of the Word file the app builds for a stated format (today's where unstated). */
export function pageLayoutFor(f: StatedFormat | null | undefined): PageLayout {
  const d = docxLayoutFor(f)
  return {
    font: d.font ?? DEFAULT_DOCX_LAYOUT.bodyFont,
    sizePt: (d.sz ?? DEFAULT_DOCX_LAYOUT.bodySz) / 2,
    spacing: (d.line ?? DEFAULT_DOCX_LAYOUT.bodyLine) / 240,
    marginIn: d.marginTwips / 1440
  }
}

const round10 = (n: number): number => Math.max(10, Math.round(n / 10) * 10)

/** Pages a page count allows, as a window: an exact "3 pages" is [2.75, 3]; a range is itself. */
export function pageWindow(pages: NumberRange): { min: number; max: number } {
  if (pages.min !== undefined && pages.max !== undefined) {
    return pages.min === pages.max ? { min: Math.max(0.25, pages.min - 0.25), max: pages.max } : { min: pages.min, max: pages.max }
  }
  if (pages.min !== undefined) return { min: pages.min, max: pages.min + 1 }
  return { min: Math.max(0.25, (pages.max as number) - 1), max: pages.max as number }
}

export interface LengthTarget {
  words: { min: number; max: number }
  /** Where the target comes from, in plain words ("3–4 pages at 12 pt Times New Roman, double spaced"). */
  basis: string
  /** Words per page used (only when the target comes from pages). */
  wordsPerPage?: number
}

/**
 * The writer's word target: stated words win; else stated pages × words per page of the file's
 * own layout (stated or default). Null when neither is stated. Pure.
 */
export function lengthTargetFor(f: StatedFormat | null | undefined): LengthTarget | null {
  if (!f) return null
  if (f.words && (f.words.min !== undefined || f.words.max !== undefined)) {
    const exact = f.words.min !== undefined && f.words.min === f.words.max
    const min = f.words.min !== undefined ? (exact ? Math.round(f.words.min * 0.9) : f.words.min) : Math.round((f.words.max as number) * 0.75)
    const max = f.words.max !== undefined ? (exact ? Math.round(f.words.max * 1.1) : f.words.max) : Math.round((f.words.min as number) * 1.25)
    return { words: { min, max }, basis: describeRange(f.words, 'words') }
  }
  if (!f.pages) return null
  const layout = pageLayoutFor(f)
  const wpp = wordsPerPage(layout)
  const w = pageWindow(f.pages)
  return {
    words: { min: round10(w.min * wpp), max: round10(w.max * wpp) },
    basis: `${describeRange(f.pages, 'pages')} at ${layout.sizePt} pt ${layout.font}, ${spacingWords(layout.spacing)}`,
    wordsPerPage: wpp
  }
}

function describeRange(r: NumberRange, unit: string): string {
  if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? `${r.min} ${unit}` : `${r.min}–${r.max} ${unit}`
  return r.min !== undefined ? `at least ${r.min} ${unit}` : `at most ${r.max} ${unit}`
}

function spacingWords(s: number): string {
  if (s === 1) return 'single spaced'
  if (s === 2) return 'double spaced'
  return `line spacing ${round2(s)}`
}

/** Spoken words a minute, the same figure the coverage check uses for a script's length. */
export const SPOKEN_WORDS_PER_MINUTE = 130

/**
 * `<stated_format>` block for the deliverable writer: the length target (from pages or words), the
 * slide count, the speaking time and the citation style the instructions state. '' when none of
 * them is stated (the prompt is then exactly today's). The layout itself is applied by the file
 * builder, never asked of the model. Pure.
 */
export function buildStatedFormatBlock(f: StatedFormat | null | undefined, kind: string): string {
  if (!f || isNothingStated(f)) return ''
  const lines: string[] = []
  const writesProse = kind === 'paper' || kind === 'mixed' || kind === 'project'
  const writesSlides = kind === 'presentation' || kind === 'mixed' || kind === 'project'
  const target = writesProse ? lengthTargetFor(f) : null
  if (target) {
    lines.push(
      `Length of the paper: the instructions ask for ${target.basis}. Write ${target.words.min}–${target.words.max} words of body text in "sections" in total (headings and references not counted); this replaces the default section and paragraph counts.`
    )
  }
  if (writesSlides && f.slides) {
    const lo = f.slides.min !== undefined ? Math.max(1, f.slides.min - 1) : undefined
    const hi = f.slides.max !== undefined ? Math.max(1, f.slides.max - 1) : undefined
    const range = lo !== undefined && hi !== undefined ? (lo === hi ? `${lo}` : `${lo}–${hi}`) : lo !== undefined ? `at least ${lo}` : `at most ${hi}`
    lines.push(
      `Number of slides: the instructions ask for ${describeRange(f.slides, 'slides')} in total. The cover slide is added for you, so produce ${range} content slides; this replaces the default slide count.`
    )
  }
  if (writesSlides && f.minutes) {
    const lo = f.minutes.min !== undefined ? Math.round(f.minutes.min * SPOKEN_WORDS_PER_MINUTE) : undefined
    const hi = f.minutes.max !== undefined ? Math.round(f.minutes.max * SPOKEN_WORDS_PER_MINUTE) : undefined
    const words = lo !== undefined && hi !== undefined ? `${lo}–${hi}` : lo !== undefined ? `at least ${lo}` : `at most ${hi}`
    lines.push(
      `Speaking time: the instructions ask for ${describeRange(f.minutes, 'minutes')}. Write ${words} spoken words of "speakerNotes" across all slides in total (about ${SPOKEN_WORDS_PER_MINUTE} words a minute).`
    )
  }
  if (f.citationStyle) lines.push(`Citation style: format every entry in "citations" (and any in-text citation) in ${f.citationStyle} style.`)
  if (lines.length === 0) return ''
  return ['<stated_format>', "The instructor's stated format. Where it gives a length or a count, it overrides the default length and count guidance.", ...lines, '</stated_format>'].join('\n')
}
