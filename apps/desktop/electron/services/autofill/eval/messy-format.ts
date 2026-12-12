/**
 * The messy-format stand-in and its delivery checks (`npm run eval -- --messy`, docs/quality/process.md
 * §0). A real model answers with markdown, curly quotes, LaTeX and lists even when told not to; the
 * plain stand-in hides every fault in how the app carries that formatting into a field or a file.
 * In messy mode every free-text unit still STARTS with its ordinary marker, then carries one fixed
 * body with its own probe tokens, so each formatting feature can be found again after delivery.
 *
 * Probe tokens: `EVQ<call seq, 3 digits><unit number, 3 digits><letter>` — letters and digits only,
 * so any renderer keeps them; distinct from the marker (`EVM…K`) so a probe never counts as a marker.
 *
 * Two shapes:
 *   block  — textarea / rich text / post body / paper paragraph / speaker notes (multi-line prose)
 *   inline — a slide bullet (single-line prose: no line structure is a valid value there)
 *
 * The four checks, decided by rule per landing (target kind = where the text landed):
 *
 *   content    every probe present, in the original order (`probe-missing` otherwise). Decides the
 *              part's state: intact = all in order; cut = an in-order prefix and nothing after it;
 *              altered = anything else. Only for the location the part is scored at.
 *   structure  block shape only. Lines are the target's own line breaks: a textarea's value, a rich
 *              text editor's innerText (block elements and <br> become line breaks, a bare "\n" in a
 *              text node renders as a space and does not), a .docx paragraph or line break, a .pptx
 *              paragraph or line break, a .md/.txt line. Each structural block (marker line, heading,
 *              first paragraph, each of the 3 bullets, each of the 2 numbered items, second paragraph,
 *              last paragraph) must start on a later line than the previous block ends on
 *              (`structure-lost`). Blocks whose probes are absent are skipped.
 *   markup     rendered targets only (rich text, .docx, .pptx): markdown syntax touching OUR OWN probe
 *              is visible text — `#`…`######` right before the heading probe, `**` before the bold probe,
 *              a single `*` before the italic probe, `[` before or `](` after the link probe
 *              (`format-leak`). Plain textarea, single-line input, .md and .txt: literal markdown is a
 *              valid value there and is never flagged. A list marker ("- ", "1. ") left as text is
 *              never flagged (it still reads as a list). Literal LaTeX (`$`, `\frac`) is recorded as an
 *              observation, never flagged: whether the product should render math is a product choice.
 *   characters every target: the second paragraph between probes I and J must hold “ ” ‘ ’ (the
 *              apostrophe too), — and é as the same code points (NFC). A clean swap to the ASCII
 *              stand-in (" ' - -- – e) is recorded as an observation, not a fault, until there is
 *              evidence the product does it by mistake; anything else (`?`, U+FFFD, mojibake, the
 *              character gone) is `chars-altered`.
 *
 * Pure: no electron, no file system, no network.
 */
import type { FormatCheck, FormatTargetKind, LandedState, MessyShape } from './types'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The fixed body
// ─────────────────────────────────────────────────────────────────────────────────────────────

const pad3 = (v: number): string => String(v).padStart(3, '0')

/** One probe token of a unit (`seq`, `n` as in `standInMarker`). */
export function messyProbe(seq: number, n: number, letter: string): string {
  return `EVQ${pad3(seq)}${pad3(n)}${letter}`
}

/** Probe letters of each shape, in text order. */
export const MESSY_LETTERS: Record<MessyShape, string[]> = {
  block: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'],
  inline: ['B', 'C', 'I', 'J', 'K', 'L']
}

/**
 * Structural blocks of the block shape, in order: each must begin on a later line than the previous
 * one ends on. '@' is the unit's marker line.
 */
export const MESSY_BLOCKS: string[][] = [['@'], ['A'], ['B', 'C'], ['D'], ['E'], ['F'], ['G'], ['H'], ['I', 'J'], ['K', 'L']]

/** The text between probes I and J (exclusive), per shape: the characters check reads it. */
const CHAR_SEGMENT: Record<MessyShape, string> = {
  block: ' opens the second paragraph with “double quotes”, ‘single quotes’, the student’s apostrophe, an em dash — and a café ',
  inline: ' “double quotes”, ‘single quotes’, the student’s apostrophe, an em dash — and a café '
}

const LINK_URL = 'https://example.edu/eval-link'

/** The messy block body (multi-line prose), marker first. */
export function messyBlockValue(marker: string, p: (letter: string) => string): string {
  return [
    `${marker} opens the formatted stand in answer.`,
    '',
    `## ${p('A')} Stand in heading`,
    '',
    `This paragraph has **${p('B')} bold words** and *${p('C')} italic words* in it.`,
    '',
    `- ${p('D')} first stand in list item`,
    `- ${p('E')} second stand in list item`,
    `- ${p('F')} third stand in list item`,
    '',
    `1. ${p('G')} first numbered step`,
    `2. ${p('H')} second numbered step`,
    '',
    `${p('I')}${CHAR_SEGMENT.block}${p('J')} visit.`,
    '',
    `The ratio $\\frac{a}{b}$ ${p('K')} stays inline beside a [${p('L')} course link](${LINK_URL}).`
  ].join('\n')
}

/** The messy inline body (one line: a slide bullet), marker first. */
export function messyInlineValue(marker: string, p: (letter: string) => string): string {
  return `${marker} stand in point with **${p('B')} bold words**, *${p('C')} italic words*, ${p('I')}${CHAR_SEGMENT.inline}${p('J')}, the ratio $\\frac{a}{b}$ ${p('K')} and a [${p('L')} course link](${LINK_URL})`
}

/** A messy unit: its value and its probes, in order. */
export function messyUnit(shape: MessyShape, marker: string, seq: number, n: number): { value: string; probes: string[] } {
  const p = (letter: string): string => messyProbe(seq, n, letter)
  return {
    value: shape === 'block' ? messyBlockValue(marker, p) : messyInlineValue(marker, p),
    probes: MESSY_LETTERS[shape].map(p)
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Checks
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Targets that render markup: markdown left as text there is visible to the reader. */
export const RENDERED_TARGETS: FormatTargetKind[] = ['rich-text', 'docx', 'pptx']

export interface MessyPartInfo {
  marker: string
  shape: MessyShape
  probes: string[]
}

type TextState = Exclude<LandedState, 'missing'>

/** The letter of a probe (its last character). */
const letterOf = (probe: string): string => probe.slice(-1)

/**
 * Positions of the probes found in order (scanning forward from the marker), and the probes found
 * anywhere. `prefix` = how many probes from the start were found in order.
 */
function findProbes(text: string, marker: string, probes: string[]): { pos: Map<string, number>; prefix: number; inOrder: boolean; found: number } {
  const pos = new Map<string, number>()
  let at = Math.max(0, text.indexOf(marker))
  let prefix = 0
  let broken = false
  for (const pr of probes) {
    const i = text.indexOf(pr, at)
    if (i >= 0) {
      pos.set(pr, i)
      at = i + pr.length
      if (!broken) prefix++
    } else {
      broken = true
    }
  }
  const found = probes.filter((pr) => text.includes(pr)).length
  return { pos, prefix, inOrder: pos.size === probes.length, found }
}

function lineIndexAt(text: string, index: number): number {
  let n = 0
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

/** true kept, false lost, null when fewer than two blocks could be located. */
function structureKept(text: string, marker: string, pos: Map<string, number>, probes: string[]): boolean | null {
  const byLetter = new Map(probes.map((p) => [letterOf(p), p]))
  const markerAt = text.indexOf(marker)
  const spans: Array<{ first: number; last: number }> = []
  for (const block of MESSY_BLOCKS) {
    const lines = block
      .map((l) => (l === '@' ? (markerAt >= 0 ? markerAt : -1) : pos.get(byLetter.get(l) || '') ?? -1))
      .filter((i) => i >= 0)
      .map((i) => lineIndexAt(text, i))
    if (lines.length) spans.push({ first: Math.min(...lines), last: Math.max(...lines) })
  }
  if (spans.length < 2) return null
  for (let k = 1; k < spans.length; k++) if (spans[k].first <= spans[k - 1].last) return false
  return true
}

/** The line of `text` holding `index`. */
function lineAround(text: string, index: number): { before: string; after: string } {
  const start = text.lastIndexOf('\n', index - 1) + 1
  const endRaw = text.indexOf('\n', index)
  const end = endRaw < 0 ? text.length : endRaw
  return { before: text.slice(start, index), after: text.slice(index, end) }
}

/** Markdown syntax touching our own probes (rendered targets only). */
function markupLeaks(text: string, pos: Map<string, number>, probes: string[]): string[] {
  const byLetter = new Map(probes.map((p) => [letterOf(p), p]))
  const at = (l: string): number => pos.get(byLetter.get(l) || '') ?? -1
  const out: string[] = []
  const a = at('A')
  if (a >= 0 && /(^|\s)#{1,6}\s*$/.test(lineAround(text, a).before)) out.push('heading')
  const b = at('B')
  if (b >= 0 && /\*\*\s*$/.test(lineAround(text, b).before)) out.push('bold')
  const c = at('C')
  if (c >= 0 && /(^|[^*])\*\s*$/.test(lineAround(text, c).before)) out.push('italic')
  const l = at('L')
  if (l >= 0) {
    const { before, after } = lineAround(text, l)
    if (/\[\s*$/.test(before) || /^\S+[^\]\n]*\]\(/.test(after)) out.push('link')
  }
  return out
}

/** Literal LaTeX next to probe K (an observation, never a fault). */
function latexLiteral(text: string, pos: Map<string, number>, probes: string[]): boolean {
  const k = probes.find((p) => letterOf(p) === 'K')
  const i = k ? pos.get(k) : undefined
  if (i === undefined) return false
  return /\\frac|\$/.test(lineAround(text, i).before)
}

interface CharFeature {
  name: string
  chars: string[]
  ascii: string[]
}

const CHAR_FEATURES: CharFeature[] = [
  { name: 'curly-double', chars: ['“', '”'], ascii: ['"'] },
  { name: 'curly-single', chars: ['‘', '’'], ascii: ["'"] },
  { name: 'em-dash', chars: ['—'], ascii: ['--', '-', '–'] },
  { name: 'accent', chars: ['é'], ascii: ['e'] }
]
const featureOf = (ch: string): CharFeature | undefined => CHAR_FEATURES.find((f) => f.chars.includes(ch))
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Characters check of the segment between probes I and J. null when the segment can't be read
 * (I or J absent, or out of order).
 */
export function checkChars(segmentRaw: string, shape: MessyShape): { altered: string[]; replaced: string[] } {
  const segment = segmentRaw.normalize('NFC').replace(/\s+/g, ' ')
  const template = CHAR_SEGMENT[shape]
  // One regex: each special character may be itself or its ASCII stand-in; other text literal,
  // whitespace flexible
  const groups: CharFeature[] = []
  let src = ''
  for (const ch of template) {
    const f = featureOf(ch)
    if (f) {
      groups.push(f)
      src += `(${[ch, ...f.ascii].map(esc).join('|')})`
    } else if (/\s/.test(ch)) {
      if (!src.endsWith('\\s*')) src += '\\s*'
    } else {
      src += esc(ch)
    }
  }
  const m = new RegExp(`^\\s*${src}\\s*$`).exec(segment)
  const altered = new Set<string>()
  const replaced = new Set<string>()
  if (m) {
    groups.forEach((f, i) => {
      if (!f.chars.includes(m[i + 1])) replaced.add(f.name)
    })
  } else {
    // Not a clean substitution: a feature is intact only when every one of its characters is there
    for (const f of CHAR_FEATURES) {
      for (const ch of f.chars) {
        const want = [...template].filter((c) => c === ch).length
        const have = [...segment].filter((c) => c === ch).length
        if (have < want) altered.add(f.name)
      }
    }
  }
  return { altered: [...altered], replaced: [...replaced] }
}

/**
 * The messy checks of one landing. null when the unit's marker is not in `text`. `state` is the
 * content verdict (see the header); `check` carries every check's outcome for the report.
 */
export function checkMessyLanding(part: MessyPartInfo, target: FormatTargetKind, text: string, where: string): { state: TextState; check: FormatCheck } | null {
  const raw = String(text || '').replace(/\r\n?/g, '\n')
  if (!part.marker || !raw.includes(part.marker)) return null
  const { pos, prefix, inOrder, found } = findProbes(raw, part.marker, part.probes)
  const n = part.probes.length
  // Cut: an in-order prefix and none of the rest anywhere; altered: anything else
  const state: TextState = inOrder ? 'intact' : prefix === found ? 'cut' : 'altered'
  const structure = part.shape === 'block' ? structureKept(raw, part.marker, pos, part.probes) : null
  const leaks = RENDERED_TARGETS.includes(target) ? markupLeaks(raw, pos, part.probes) : []
  const byLetter = new Map(part.probes.map((p) => [letterOf(p), p]))
  const iAt = pos.get(byLetter.get('I') || '')
  const jAt = pos.get(byLetter.get('J') || '')
  const chars = iAt !== undefined && jAt !== undefined && jAt > iAt ? checkChars(raw.slice(iAt + (byLetter.get('I') || '').length, jAt), part.shape) : null
  return {
    state,
    check: {
      target,
      where: where.replace(/\s+/g, ' ').trim().slice(0, 60),
      probesExpected: n,
      probesFound: found,
      inOrder,
      structureKept: structure,
      leaks,
      charsAltered: chars?.altered ?? [],
      charsReplaced: chars?.replaced ?? [],
      charsChecked: Boolean(chars),
      latexLiteral: latexLiteral(raw, pos, part.probes)
    }
  }
}

/** Which formatting faults a check carries (no content: that is the part's state). */
export function formatFaults(c: FormatCheck): Array<'structure-lost' | 'format-leak' | 'chars-altered'> {
  const out: Array<'structure-lost' | 'format-leak' | 'chars-altered'> = []
  if (c.structureKept === false) out.push('structure-lost')
  if (c.leaks.length) out.push('format-leak')
  if (c.charsAltered.length) out.push('chars-altered')
  return out
}

/** The target kind of a page control from the control dump (tag / type). */
export function pageTargetKind(c: { tag: string; type: string }): FormatTargetKind {
  if (c.tag === 'textarea') return 'textarea'
  if (c.tag === 'input') return 'text-input'
  return 'rich-text'
}
