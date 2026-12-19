/**
 * The writer's markup, read once into one neutral structure that every target renders in its own
 * formatting (a rich-text box's elements, Word paragraphs and runs, slide paragraphs and runs).
 * A model answers with markdown, LaTeX and lists even when told not to; written as-is into a rendered
 * target the reader sees "## Heading" and "**bold**" (docs/quality/benchmark.md "Messy-format
 * stand-in": one root cause, 20 cases).
 *
 * Parsing is markdown-it (CommonMark + tables + strikethrough; MIT, no native code). On top of it,
 * only what keeps a student's answer intact:
 *   - raw HTML is text, never markup (`html: false`);
 *   - a line break the writer typed is a line break (`breaks: true`);
 *   - indented text is a paragraph, not code; a line of dashes under text is not a heading; a
 *     "[1]: https://…" line stays visible (rules `code`, `lheading`, `reference` off);
 *   - math is carried literally, delimiters included: `$…$`, `$$…$$`, `\(…\)`, `\[…\]`,
 *     `\begin{x}…\end{x}` (markdown would eat its backslashes and read `_` and `*` as emphasis);
 *   - an asterisk inside a word or number is an asterisk (`2*3*4`, `a**b`), as CommonMark already
 *     rules for `_`.
 *
 * Outcome check (AGENTS.md "validate outcomes"): the structure must hold every letter and digit of
 * the source, in order, apart from what markup legitimately hides (a link's address, a list item's
 * number, a code fence's language, an entity's name). When it does not, `parseMarkup` returns null
 * and the caller writes the text as it always did.
 *
 * Pure: no electron, no file system, no network.
 */
import MarkdownIt, { type MarkdownIt as MarkdownParser, type StateInline, type Token } from 'markdown-it'

export interface MarkupRun {
  text: string
  bold?: true
  italic?: true
  strike?: true
  code?: true
  /** Literal math, delimiters included. */
  math?: true
  /** http(s) or mailto address the text links to. */
  href?: string
  /** A line break inside the block (text is ''). */
  br?: true
}

export type MarkupBlock =
  | { kind: 'heading'; level: number; runs: MarkupRun[] }
  /** `indent` > 0: a further paragraph of the list item at depth indent - 1. */
  | { kind: 'paragraph'; runs: MarkupRun[]; quote?: true; indent?: number }
  /** One list item's first paragraph. `listId` is shared by the items of one list. */
  | { kind: 'item'; ordered: boolean; number: number; depth: number; listId: number; runs: MarkupRun[] }
  | { kind: 'code'; text: string }
  /** rows[0] is the header row when `header`. */
  | { kind: 'table'; header: boolean; rows: MarkupRun[][][] }

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Parser
// ─────────────────────────────────────────────────────────────────────────────────────────────

const isWordChar = (ch: string | undefined): boolean => Boolean(ch) && /[\p{L}\p{N}]/u.test(ch as string)

/** Where literal math starting at `pos` ends (exclusive), or -1. */
function mathEnd(src: string, pos: number, max: number): number {
  const two = src.slice(pos, pos + 2)
  if (two === '\\(' || two === '\\[') {
    const close = two === '\\(' ? '\\)' : '\\]'
    const end = src.indexOf(close, pos + 2)
    return end >= 0 && end + 2 <= max ? end + 2 : -1
  }
  if (src.startsWith('\\begin{', pos)) {
    const name = /^\\begin\{([A-Za-z*]+)\}/.exec(src.slice(pos, pos + 40))?.[1]
    if (!name) return -1
    const close = `\\end{${name}}`
    const end = src.indexOf(close, pos)
    return end >= 0 && end + close.length <= max ? end + close.length : -1
  }
  if (src[pos] !== '$') return -1
  if (two === '$$') {
    const end = src.indexOf('$$', pos + 2)
    return end > pos + 2 && end + 2 <= max ? end + 2 : -1
  }
  // Inline: no space after the opening sign, none before the closing one, and no digit after it —
  // so "$5 and $10" is money, not math
  if (/\s/.test(src[pos + 1] || ' ')) return -1
  for (let i = pos + 1; i < max; i++) {
    const ch = src[i]
    if (ch === '\\') i++
    else if (ch === '\n' && src[i + 1] === '\n') return -1
    else if (ch === '$') {
      if (/\s/.test(src[i - 1]) || /\d/.test(src[i + 1] || '')) return -1
      return i > pos + 1 ? i + 1 : -1
    }
  }
  return -1
}

function mathRule(state: StateInline, silent: boolean): boolean {
  const ch = state.src[state.pos]
  if (ch !== '$' && ch !== '\\') return false
  const end = mathEnd(state.src, state.pos, state.posMax)
  if (end < 0) return false
  if (!silent) {
    const token = state.push('math_inline', '', 0)
    token.content = state.src.slice(state.pos, end)
  }
  state.pos = end
  return true
}

/** A run of asterisks with a letter or digit on both sides is text (`2*3*4`, `a**b`). */
function intrawordAsteriskRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state
  if (src[pos] !== '*' || !isWordChar(src[pos - 1])) return false
  let end = pos
  while (end < state.posMax && src[end] === '*') end++
  if (!isWordChar(src[end])) return false
  if (!silent) state.pending += src.slice(pos, end)
  state.pos = end
  return true
}

let parser: MarkdownParser | null = null
function md(): MarkdownParser {
  if (parser) return parser
  const m = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true })
  m.disable(['code', 'lheading', 'reference'])
  m.inline.ruler.before('escape', 'math_literal', mathRule)
  m.inline.ruler.before('emphasis', 'intraword_asterisk', intrawordAsteriskRule)
  parser = m
  return m
}

const attr = (t: Token, name: string): string => String(t.attrGet(name) ?? '')

const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i

interface InlineHidden {
  /** Text the markup hides from the reader (link addresses), for the outcome check. */
  hidden: string[]
}

function runsOf(children: Token[] | null, hiddenOut: InlineHidden): MarkupRun[] {
  const out: MarkupRun[] = []
  let bold = 0
  let italic = 0
  let strike = 0
  const hrefs: Array<string | undefined> = []
  const push = (text: string, extra: Partial<MarkupRun> = {}): void => {
    if (!text && !extra.br) return
    const href = hrefs.length ? hrefs[hrefs.length - 1] : undefined
    const run: MarkupRun = { text, ...(bold ? { bold: true as const } : {}), ...(italic ? { italic: true as const } : {}), ...(strike ? { strike: true as const } : {}), ...(href ? { href } : {}), ...extra }
    const last = out[out.length - 1]
    if (last && !last.br && !run.br && sameStyle(last, run)) last.text += run.text
    else out.push(run)
  }
  for (const t of children || []) {
    switch (t.type) {
      case 'text':
      case 'text_special':
        push(t.content)
        break
      case 'code_inline':
        push(t.content, { code: true })
        break
      case 'math_inline':
        push(t.content, { math: true })
        break
      case 'softbreak':
      case 'hardbreak':
        push('', { br: true })
        break
      case 'strong_open':
        bold++
        break
      case 'strong_close':
        bold = Math.max(0, bold - 1)
        break
      case 'em_open':
        italic++
        break
      case 'em_close':
        italic = Math.max(0, italic - 1)
        break
      case 's_open':
        strike++
        break
      case 's_close':
        strike = Math.max(0, strike - 1)
        break
      case 'link_open': {
        const raw = attr(t, 'href')
        let shown = raw
        try {
          shown = decodeURI(raw)
        } catch {
          /* keep as written */
        }
        hiddenOut.hidden.push(shown, attr(t, 'title'))
        hrefs.push(SAFE_HREF.test(raw) ? raw : undefined)
        break
      }
      case 'link_close':
        hrefs.pop()
        break
      case 'image': {
        const src = attr(t, 'src')
        hiddenOut.hidden.push(src, attr(t, 'title'))
        hrefs.push(SAFE_HREF.test(src) ? src : undefined)
        push(t.content || src)
        hrefs.pop()
        break
      }
      default:
        if (t.content) push(t.content)
    }
  }
  // A break at either end of a block is not a line of its own
  while (out.length && out[0].br) out.shift()
  while (out.length && out[out.length - 1].br) out.pop()
  return out
}

function sameStyle(a: MarkupRun, b: MarkupRun): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.math === b.math && a.href === b.href
}

function blocksOf(tokens: Token[], hidden: InlineHidden): MarkupBlock[] {
  const out: MarkupBlock[] = []
  const lists: Array<{ ordered: boolean; next: number; id: number }> = []
  /** Per open list item: whether its first paragraph was written. */
  const items: Array<{ first: boolean }> = []
  let listSeq = 0
  let quote = 0
  let table: { header: boolean; rows: MarkupRun[][][] } | null = null
  let headingLevel = 0

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    switch (t.type) {
      case 'bullet_list_open':
        lists.push({ ordered: false, next: 1, id: ++listSeq })
        break
      case 'ordered_list_open': {
        const start = Number(attr(t, 'start') || 1)
        hidden.hidden.push(String(Number.isFinite(start) ? start : 1))
        lists.push({ ordered: true, next: Number.isFinite(start) ? start : 1, id: ++listSeq })
        break
      }
      case 'bullet_list_close':
      case 'ordered_list_close':
        lists.pop()
        break
      case 'list_item_open':
        items.push({ first: true })
        if (lists.length && lists[lists.length - 1].ordered) hidden.hidden.push(t.info || '')
        break
      case 'list_item_close': {
        const item = items.pop()
        const list = lists[lists.length - 1]
        // An item with no text of its own still takes its number
        if (item?.first && list) {
          out.push({ kind: 'item', ordered: list.ordered, number: list.next, depth: lists.length - 1, listId: list.id, runs: [] })
        }
        if (list) list.next++
        break
      }
      case 'blockquote_open':
        quote++
        break
      case 'blockquote_close':
        quote = Math.max(0, quote - 1)
        break
      case 'heading_open':
        headingLevel = Number(t.tag.slice(1)) || 1
        break
      case 'heading_close':
        headingLevel = 0
        break
      case 'table_open':
        table = { header: false, rows: [] }
        break
      case 'thead_open':
        if (table) table.header = true
        break
      case 'tr_open':
        table?.rows.push([])
        break
      case 'table_close':
        if (table && table.rows.length) out.push({ kind: 'table', header: table.header, rows: table.rows })
        table = null
        break
      case 'fence':
        hidden.hidden.push(t.info || '')
        out.push({ kind: 'code', text: t.content.replace(/\n+$/, '') })
        break
      case 'inline': {
        const runs = runsOf(t.children, hidden)
        if (table) {
          table.rows[table.rows.length - 1]?.push(runs)
        } else if (headingLevel) {
          out.push({ kind: 'heading', level: headingLevel, runs })
        } else if (lists.length && items.length && items[items.length - 1].first) {
          const list = lists[lists.length - 1]
          items[items.length - 1].first = false
          out.push({ kind: 'item', ordered: list.ordered, number: list.next, depth: lists.length - 1, listId: list.id, runs })
        } else if (runs.length) {
          out.push({ kind: 'paragraph', runs, ...(quote ? { quote: true as const } : {}), ...(lists.length ? { indent: lists.length } : {}) })
        }
        break
      }
      default:
        break
    }
  }
  return out
}

const wordChars = (s: string): string => (s.normalize('NFKC').match(/[\p{L}\p{N}]/gu) || []).join('')

/**
 * Every letter and digit of `source` is in `shown`, in order, except at most the ones the markup
 * hides (`hidden`: link addresses, list numbers, fence languages) and entity names.
 */
function carriesAll(source: string, shown: string, hidden: string[]): boolean {
  const want = wordChars(source)
  const have = wordChars(shown)
  const entityChars = (source.match(/&#?[A-Za-z0-9]+;/g) || []).reduce((n, e) => n + e.length, 0)
  const allowed = hidden.reduce((n, h) => n + wordChars(h).length, 0) + entityChars
  if (want.length - have.length > allowed || have.length > want.length + entityChars) return false
  let j = 0
  let skipped = 0
  for (let i = 0; i < want.length && j < have.length; i++) {
    if (want[i] === have[j]) j++
    else skipped++
  }
  // Decoded entities add characters the source never spelled: allow that many unmatched
  return have.length - j <= entityChars && skipped <= allowed + (want.length - have.length)
}

/**
 * The writer's text as blocks, or null when it cannot be carried faithfully (the caller then writes
 * the text unchanged).
 */
export function parseMarkup(text: string): MarkupBlock[] | null {
  const source = String(text ?? '').replace(/\r\n?/g, '\n')
  if (!source.trim()) return []
  try {
    const hidden: InlineHidden = { hidden: [] }
    const blocks = blocksOf(md().parse(source, {}), hidden)
    return carriesAll(source, markupPlainText(blocks, { numbers: false }), hidden.hidden) ? blocks : null
  } catch {
    return null
  }
}

/**
 * One line of the writer's text as runs (a slide bullet, a label): inline markup only, line breaks
 * become spaces. Falls back to the text itself when it cannot be carried faithfully.
 */
export function parseInlineMarkup(text: string): MarkupRun[] {
  const source = String(text ?? '').replace(/\s*\r?\n\s*/g, ' ')
  if (!source) return []
  try {
    const hidden: InlineHidden = { hidden: [] }
    const tokens = md().parseInline(source, {})
    const runs = runsOf(tokens[0]?.children || [], hidden).map((r) => (r.br ? { text: ' ' } : r))
    if (carriesAll(source, runsPlainText(runs), hidden.hidden)) return runs
  } catch {
    /* fall through */
  }
  return [{ text: source }]
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Reading the structure
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A link whose text is not its own address shows the address after it where links cannot be live. */
export function linkSuffix(run: MarkupRun): string {
  if (!run.href) return ''
  const bare = (s: string): string => s.replace(/^(?:https?:\/\/|mailto:)/i, '').replace(/\/+$/, '').toLowerCase()
  return bare(run.text) === bare(run.href) ? '' : ` (${run.href})`
}

/** The visible text of runs (line breaks as line feeds). */
export function runsPlainText(runs: MarkupRun[], opts: { links?: boolean } = {}): string {
  let out = ''
  runs.forEach((r, i) => {
    if (r.br) {
      out += '\n'
      return
    }
    out += r.text
    // The address follows the last run of one link, once
    if (opts.links && r.href && runs[i + 1]?.href !== r.href) out += linkSuffix({ ...r, text: linkText(runs, i) })
  })
  return out
}

/** The whole text of the link that ends at run `i` (a link can span several styled runs). */
export function linkText(runs: MarkupRun[], i: number): string {
  let start = i
  while (start > 0 && runs[start - 1].href === runs[i].href && !runs[start - 1].br) start--
  return runs
    .slice(start, i + 1)
    .map((r) => r.text)
    .join('')
}

/** The visible text of blocks: one line per block line, list items with their marker. */
export function markupPlainText(blocks: MarkupBlock[], opts: { numbers?: boolean; links?: boolean } = {}): string {
  const lines: string[] = []
  let prev: MarkupBlock | null = null
  for (const b of blocks) {
    const tight = prev !== null && b.kind === 'item' && prev.kind === 'item'
    if (prev !== null && !tight) lines.push('')
    switch (b.kind) {
      case 'heading':
        lines.push(runsPlainText(b.runs, opts))
        break
      case 'paragraph':
        lines.push(`${'  '.repeat(b.indent || 0)}${runsPlainText(b.runs, opts)}`)
        break
      case 'item':
        lines.push(`${'  '.repeat(b.depth)}${b.ordered ? (opts.numbers === false ? '' : `${b.number}. `) : '• '}${runsPlainText(b.runs, opts)}`)
        break
      case 'code':
        lines.push(b.text)
        break
      case 'table':
        for (const row of b.rows) lines.push(row.map((cell) => runsPlainText(cell, opts)).join(' | '))
        break
    }
    prev = b
  }
  return lines.join('\n')
}

/**
 * Speaker notes for a writer that takes plain text only (PptxGenJS `addNotes`): the writer's
 * markup read as blocks, one block per paragraph, no markup marks; a link keeps its address after
 * its text. Text that cannot be carried faithfully goes in as written.
 */
export function notesPlainText(text: string): string {
  const blocks = parseMarkup(text)
  return (blocks && blocks.length > 0 ? markupPlainText(blocks, { links: true }) : String(text ?? '')).trim()
}

/** True when the blocks hold anything a plain write would lose or show as markup. */
export function hasFormatting(blocks: MarkupBlock[], source: string): boolean {
  if (blocks.some((b) => b.kind !== 'paragraph' || b.quote || b.runs.some((r) => r.bold || r.italic || r.strike || r.code || r.href))) return true
  // Plain paragraphs: formatted only when the parser changed the text itself (an escape, an entity)
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
  return flat(markupPlainText(blocks)) !== flat(source)
}

/** True when the runs hold any formatting. */
export function runsHaveFormatting(runs: MarkupRun[]): boolean {
  return runs.some((r) => r.bold || r.italic || r.strike || r.code || r.href)
}
