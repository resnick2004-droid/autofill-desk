/**
 * The neutral markup structure (format/markup.ts) rendered as Word and PowerPoint XML: paragraphs
 * and runs with real bold, italic, lists, links and tables instead of the writer's markdown as text.
 * Math stays literal (a product choice recorded in docs/quality/benchmark.md).
 *
 * Pure: strings in, strings out.
 */
import { linkSuffix, linkText, type MarkupBlock, type MarkupRun } from './markup'

function xmlEsc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Word (.docx)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface DocxRunStyle {
  font: string
  colorHex: string
  /** Half-points (22 = 11 pt). */
  sz: number
  bold?: boolean
  italic?: boolean
}

/** What a document collects while its body is written: link targets and numbered lists. */
export interface DocxContext {
  /** External link targets; relationship id = `rIdL${index + 1}`. */
  links: string[]
  /** One entry per ordered list: numbering instance `index + 2` (1 is the shared bullet list). */
  orderedLists: Array<{ key: string; start: number; depth: number }>
  /** Bumped per parsed text so list ids of different texts never collide. */
  textSeq: number
  usesLists: boolean
}

export const newDocxContext = (): DocxContext => ({ links: [], orderedLists: [], textSeq: 0, usesLists: false })

const MONO_FONT = 'Courier New'

function docxRunXml(text: string, run: Partial<MarkupRun>, base: DocxRunStyle, link = false): string {
  const font = run.code ? MONO_FONT : base.font
  const rPr =
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>` +
    (base.bold || run.bold ? '<w:b/>' : '') +
    (base.italic || run.italic ? '<w:i/>' : '') +
    (run.strike ? '<w:strike/>' : '') +
    `<w:color w:val="${link ? '1D4ED8' : base.colorHex}"/>` +
    `<w:sz w:val="${base.sz}"/><w:szCs w:val="${base.sz}"/>` +
    (link ? '<w:u w:val="single"/>' : '')
  return `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`
}

/** Runs of one Word paragraph. Links become real hyperlinks (collected in `ctx.links`). */
export function docxRunsXml(runs: MarkupRun[], ctx: DocxContext, base: DocxRunStyle): string {
  let out = ''
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]
    if (r.br) {
      out += '<w:r><w:br/></w:r>'
      continue
    }
    if (!r.href) {
      out += docxRunXml(r.text, r, base)
      continue
    }
    // Every consecutive run of one link goes inside one hyperlink element
    let inner = ''
    let j = i
    for (; j < runs.length && runs[j].href === r.href && !runs[j].br; j++) inner += docxRunXml(runs[j].text, runs[j], base, true)
    let id = ctx.links.indexOf(r.href)
    if (id < 0) id = ctx.links.push(r.href) - 1
    out += `<w:hyperlink r:id="rIdL${id + 1}" w:history="1">${inner}</w:hyperlink>`
    i = j - 1
  }
  return out
}

export interface DocxBodyStyle {
  body: DocxRunStyle
  /** A heading inside the text (the section's own heading is the caller's). */
  heading: DocxRunStyle
  /** Paragraph spacing XML (`<w:spacing …/>`) of a body paragraph. */
  spacing: string
  /**
   * A stated format's layout (portal/deliver/stated-format.ts); absent = today's values. Spacing XML
   * of a list item and of a heading inside the text, and a first-line indent (twips) for prose
   * paragraphs that have no indent of their own.
   */
  itemSpacing?: string
  headingSpacing?: string
  firstLineIndent?: number
}

const TABLE_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>`).join('')

/** Blocks as Word paragraphs (and tables). */
export function docxBlocksXml(blocks: MarkupBlock[], ctx: DocxContext, style: DocxBodyStyle): string {
  const seq = ++ctx.textSeq
  const para = (pPrInner: string, runsXml: string): string => `<w:p><w:pPr><w:pStyle w:val="Normal"/>${pPrInner}</w:pPr>${runsXml}</w:p>`
  let out = ''
  for (const b of blocks) {
    switch (b.kind) {
      case 'heading':
        out += `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:keepNext/>${style.headingSpacing ?? '<w:spacing w:before="200" w:after="100" w:line="276" w:lineRule="auto"/>'}</w:pPr>${docxRunsXml(b.runs, ctx, style.heading)}</w:p>`
        break
      case 'paragraph': {
        const left = (b.indent ? 360 * b.indent + 360 : 0) + (b.quote ? 480 : 0)
        const border = b.quote ? '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CBD5E1"/></w:pBdr>' : ''
        const ind = left ? `<w:ind w:left="${left}"/>` : style.firstLineIndent ? `<w:ind w:firstLine="${style.firstLineIndent}"/>` : ''
        out += para(`${border}${style.spacing}${ind}`, docxRunsXml(b.runs, ctx, style.body))
        break
      }
      case 'item': {
        ctx.usesLists = true
        const depth = Math.min(b.depth, 2)
        let numId = 1
        if (b.ordered) {
          const key = `${seq}:${b.listId}`
          let at = ctx.orderedLists.findIndex((l) => l.key === key)
          if (at < 0) at = ctx.orderedLists.push({ key, start: b.number, depth }) - 1
          numId = at + 2
        }
        out += para(`<w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${numId}"/></w:numPr>${style.itemSpacing ?? '<w:spacing w:before="0" w:after="80" w:line="320" w:lineRule="auto"/>'}`, docxRunsXml(b.runs, ctx, style.body))
        break
      }
      case 'code': {
        const lines = b.text.split('\n')
        const runsXml = lines.map((line, i) => (i > 0 ? '<w:r><w:br/></w:r>' : '') + docxRunXml(line, { code: true }, { ...style.body, sz: Math.max(16, style.body.sz - 2) })).join('')
        out += para(`${style.spacing}<w:ind w:left="360"/>`, runsXml)
        break
      }
      case 'table': {
        const rows = b.rows
          .map((row, r) => {
            const cells = row
              .map((cell) => {
                const cellStyle = b.header && r === 0 ? { ...style.body, bold: true } : style.body
                return `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p><w:pPr><w:pStyle w:val="Normal"/><w:spacing w:before="40" w:after="40"/></w:pPr>${docxRunsXml(cell, ctx, cellStyle)}</w:p></w:tc>`
              })
              .join('')
            return `<w:tr>${cells}</w:tr>`
          })
          .join('')
        out += `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${TABLE_BORDERS}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>${rows}</w:tbl>`
        // A paragraph after a table keeps the next block (or the document's end) apart from it
        out += para('<w:spacing w:before="0" w:after="80"/>', '')
        break
      }
    }
  }
  return out
}

/** word/numbering.xml for the lists `ctx` collected: one bullet list, one instance per ordered list. */
export function docxNumberingXml(ctx: DocxContext): string {
  const bulletChars = ['•', '◦', '▪']
  const level = (i: number, fmt: string, text: string): string =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
    `<w:pPr><w:ind w:left="${720 + 360 * i}" w:hanging="360"/></w:pPr></w:lvl>`
  const bullets = [0, 1, 2].map((i) => level(i, 'bullet', bulletChars[i])).join('')
  const decimals = [0, 1, 2].map((i) => level(i, i === 1 ? 'lowerLetter' : i === 2 ? 'lowerRoman' : 'decimal', `%${i + 1}.`)).join('')
  const nums =
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
    ctx.orderedLists
      .map((l, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${l.depth}"><w:startOverride w:val="${Math.max(0, Math.floor(l.start))}"/></w:lvlOverride></w:num>`)
      .join('')
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${bullets}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${decimals}</w:abstractNum>` +
    `${nums}</w:numbering>`
  )
}

/** Relationship elements for the links `ctx` collected (word/_rels/document.xml.rels). */
export function docxLinkRelsXml(ctx: DocxContext): string {
  return ctx.links
    .map((href, i) => `<Relationship Id="rIdL${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEsc(href)}" TargetMode="External"/>`)
    .join('')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// PowerPoint (.pptx)
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface PptxRunStyle {
  /** Hundredths of a point. */
  sz: number
  colorHex?: string
  font?: string
  bold?: boolean
  italic?: boolean
}

function pptxRunXml(text: string, run: Partial<MarkupRun>, base: PptxRunStyle): string {
  const font = run.code ? 'Consolas' : base.font
  const attrs = ` lang="en-US" sz="${base.sz}"${base.bold || run.bold ? ' b="1"' : ''}${base.italic || run.italic ? ' i="1"' : ''}${run.strike ? ' strike="sngStrike"' : ''}`
  const fill = base.colorHex ? `<a:solidFill><a:srgbClr val="${base.colorHex}"/></a:solidFill>` : ''
  const latin = font ? `<a:latin typeface="${font}"/>` : ''
  const rPr = fill || latin ? `<a:rPr${attrs}>${fill}${latin}</a:rPr>` : `<a:rPr${attrs}/>`
  return `<a:r>${rPr}<a:t>${xmlEsc(text)}</a:t></a:r>`
}

/**
 * Runs of one slide paragraph. A slide link is not live here: its address follows its text in
 * brackets unless the text is the address.
 */
export function pptxRunsXml(runs: MarkupRun[], base: PptxRunStyle): string {
  if (runs.length === 0) return pptxRunXml('', {}, base)
  let out = ''
  runs.forEach((r, i) => {
    if (r.br) {
      out += `<a:br><a:rPr lang="en-US" sz="${base.sz}"/></a:br>`
      return
    }
    out += pptxRunXml(r.text, r, base)
    if (r.href && runs[i + 1]?.href !== r.href) {
      const suffix = linkSuffix({ ...r, text: linkText(runs, i) })
      if (suffix) out += pptxRunXml(suffix, {}, base)
    }
  })
  return out
}

/** Blocks as the paragraphs of a notes page (plain layout: list markers as text). */
export function pptxNotesParasXml(blocks: MarkupBlock[], base: PptxRunStyle): string {
  const p = (inner: string): string => `<a:p>${inner}</a:p>`
  const marker = (text: string): MarkupRun[] => (text ? [{ text }] : [])
  let out = ''
  for (const b of blocks) {
    switch (b.kind) {
      case 'heading':
        out += p(pptxRunsXml(b.runs, { ...base, bold: true }))
        break
      case 'paragraph':
        out += p(pptxRunsXml([...marker('    '.repeat(b.indent || 0)), ...b.runs], base))
        break
      case 'item':
        out += p(pptxRunsXml([...marker(`${'    '.repeat(b.depth)}${b.ordered ? `${b.number}. ` : '• '}`), ...b.runs], base))
        break
      case 'code':
        out += b.text
          .split('\n')
          .map((line) => p(pptxRunXml(line, { code: true }, base)))
          .join('')
        break
      case 'table':
        out += b.rows
          .map((row, r) => {
            const cells: MarkupRun[] = []
            row.forEach((cell, c) => {
              if (c > 0) cells.push({ text: '  |  ' })
              cells.push(...cell)
            })
            return p(pptxRunsXml(cells, b.header && r === 0 ? { ...base, bold: true } : base))
          })
          .join('')
        break
    }
  }
  return out
}
