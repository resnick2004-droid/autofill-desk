/**
 * Direct PDF deliverable exporter (zero extra npm dependencies).
 *
 * Builds print-ready HTML matching the deliverable's stated format (margins, font family, font
 * size, line spacing, title page, markdown formatting, headings, lists, tables, hanging-indent
 * References, and monospace code), then renders it to a real PDF buffer through Electron's
 * built-in Chromium `BrowserWindow.webContents.printToPDF()`.
 *
 * Pure HTML generation (`buildAcademicPdfHtml`) has zero Electron or filesystem dependencies.
 * `renderHtmlToPdf` lazily loads Electron and says why it made no PDF when Electron is unavailable
 * or not ready (so plain Node unit tests never crash).
 */
import { mkdirSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import katex from 'katex'
import { parseInlineMarkup, parseMarkup, runsPlainText, type MarkupBlock, type MarkupRun } from '../../format/markup'
import type { DeliverableBlueprint, DeliverableSectionSpec } from './deliverable-engine'
import { isMonospaceFace } from './format-faces'
import { docxLayoutFor } from './stated-format'
import { chartSpecFromTableRows, renderChartSvg } from './visual-renderer'
import { renderRoughProcessSvg } from './rough-renderer'

const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:)/i

const SANS_FACES = new Set([
  'arial',
  'helvetica',
  'calibri',
  'verdana',
  'tahoma',
  'trebuchet ms',
  'segoe ui',
  'roboto',
  'open sans',
  'lato',
  'inter',
  'optima',
  'futura',
  'gill sans',
  'avenir'
])

const MONO_FONT_STACK = '"Courier New", Courier, Menlo, Monaco, monospace'
const DEFAULT_BODY_FONT_STACK = '"Georgia", "Times New Roman", serif'
const DEFAULT_HEADING_FONT_STACK = '"Calibri", "Helvetica Neue", Arial, sans-serif'
const DEFAULT_LINE_SPACING = 1.35
const DEFAULT_BODY_SIZE_PT = 11
const DEFAULT_MARGIN_IN = 1

const PDF_MAGIC = '%PDF-'

export function hasPdfMagicHeader(buf: Buffer | Uint8Array | null | undefined): boolean {
  if (!buf || buf.length < 5) return false
  return Buffer.from(buf.subarray(0, 5)).toString('latin1') === PDF_MAGIC
}

function htmlEsc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Strips any character that could escape a quoted CSS font-family name or inject CSS rules. */
function sanitizeCssFontFace(face: string): string {
  return String(face || '')
    .replace(/["'\\;{}()<>:/*\r\n]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
}

function cssFontStack(face: string): string {
  const clean = sanitizeCssFontFace(face)
  if (!clean) return DEFAULT_BODY_FONT_STACK
  const low = clean.toLowerCase()
  if (isMonospaceFace(low)) {
    return low === 'courier new' ? MONO_FONT_STACK : `"${clean}", ${MONO_FONT_STACK}`
  }
  if (SANS_FACES.has(low)) {
    if (low === 'arial') return '"Arial", Helvetica, sans-serif'
    if (low === 'helvetica') return '"Helvetica", Arial, sans-serif'
    if (low === 'calibri') return DEFAULT_HEADING_FONT_STACK
    return `"${clean}", Arial, Helvetica, sans-serif`
  }
  if (low === 'times new roman') return '"Times New Roman", Times, serif'
  if (low === 'times') return '"Times", "Times New Roman", serif'
  if (low === 'georgia') return DEFAULT_BODY_FONT_STACK
  return `"${clean}", Georgia, "Times New Roman", serif`
}

function formatCssNum(n: number): string {
  const rounded = Math.round(n * 1000) / 1000
  return String(rounded)
}

function visiblePlainText(text: string): string {
  return runsPlainText(parseInlineMarkup(String(text || '')), { links: true })
}

/**
 * Renders LaTeX math spans (`$$...$$` display or `$...$` inline) into native Chromium MathML
 * via KaTeX (`output: 'mathml'`) — zero external fonts or network requests, 100% offline CSP safe.
 * Skips plain currency values like `$50` or `$1,200.00`.
 */
export function renderTextWithKatexMath(raw: string): string {
  const s = String(raw || '')
  if (!s.includes('$')) return htmlEsc(s)
  const re = /\$\$([\s\S]+?)\$\$|\$(?!\s)(?!\d+(?:[.,]\d+)*(?:\s|$|[),.;:!?]))([^$\n]+?)(?<!\s)\$/g
  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    out += htmlEsc(s.slice(last, m.index))
    const displayExpr = m[1]
    const inlineExpr = m[2]
    const expr = (displayExpr ?? inlineExpr ?? '').trim()
    const isDisplay = displayExpr !== undefined
    if (expr) {
      try {
        const rendered = katex.renderToString(expr, {
          displayMode: isDisplay,
          output: 'mathml',
          throwOnError: false,
          strict: false
        })
        out += `<span class="math-rendered" data-tex="${htmlEsc(m[0])}">${rendered}</span>`
      } catch {
        out += htmlEsc(m[0])
      }
    } else {
      out += htmlEsc(m[0])
    }
    last = m.index + m[0].length
  }
  out += htmlEsc(s.slice(last))
  return out
}

function renderSingleRunHtml(run: MarkupRun): string {
  let out = run.code ? htmlEsc(run.text) : renderTextWithKatexMath(run.text)
  if (run.code) out = `<code>${out}</code>`
  if (run.strike) out = `<del>${out}</del>`
  if (run.italic) out = `<em>${out}</em>`
  if (run.bold) out = `<strong>${out}</strong>`
  return out
}

function renderRunsHtml(runs: MarkupRun[]): string {
  let out = ''
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]
    if (r.br) {
      out += '<br>'
      continue
    }
    const href = r.href && SAFE_HREF_RE.test(r.href) ? r.href : undefined
    if (!href) {
      out += renderSingleRunHtml(r)
      continue
    }
    // Group consecutive runs belonging to the same hyperlink inside a single <a> element
    let inner = ''
    let j = i
    for (; j < runs.length && runs[j].href === r.href && !runs[j].br; j++) {
      inner += renderSingleRunHtml(runs[j])
    }
    out += `<a href="${htmlEsc(href)}">${inner}</a>`
    i = j - 1
  }
  return out
}

interface OpenList {
  tag: 'ul' | 'ol'
  listId: number
  depth: number
  openLi: boolean
}

function renderBlocksHtml(blocks: MarkupBlock[]): string {
  const parts: string[] = []
  const listStack: OpenList[] = []

  const closeTopList = (): void => {
    const top = listStack.pop()
    if (!top) return
    if (top.openLi) parts.push('</li>')
    parts.push(`</${top.tag}>`)
  }

  const closeAllLists = (): void => {
    while (listStack.length > 0) closeTopList()
  }

  for (const b of blocks) {
    if (b.kind === 'item') {
      const tag: 'ul' | 'ol' = b.ordered ? 'ol' : 'ul'
      const depth = Math.min(b.depth, 4)

      while (listStack.length > 0 && listStack[listStack.length - 1].depth > depth) {
        closeTopList()
      }
      const top = listStack[listStack.length - 1]
      if (top && top.depth === depth && (top.listId !== b.listId || top.tag !== tag)) {
        closeTopList()
      }

      const cur = listStack[listStack.length - 1]
      if (!cur || cur.depth < depth) {
        const startAttr = tag === 'ol' && b.number !== 1 ? ` start="${Math.max(0, Math.floor(b.number))}"` : ''
        parts.push(`<${tag}${startAttr}>`)
        listStack.push({ tag, listId: b.listId, depth, openLi: false })
      }

      const active = listStack[listStack.length - 1]
      if (active.openLi) parts.push('</li>')
      parts.push(`<li>${renderRunsHtml(b.runs)}`)
      active.openLi = true
      continue
    }

    closeAllLists()

    switch (b.kind) {
      case 'heading': {
        const hTag = b.level <= 2 ? 'h3' : 'h4'
        parts.push(`<${hTag} class="sub-heading">${renderRunsHtml(b.runs)}</${hTag}>`)
        break
      }
      case 'paragraph': {
        if (b.quote) {
          parts.push(`<blockquote><p>${renderRunsHtml(b.runs)}</p></blockquote>`)
        } else if (b.indent && b.indent > 0) {
          const padIn = formatCssNum(b.indent * 0.35)
          parts.push(`<p class="list-continuation" style="margin-left: ${padIn}in;">${renderRunsHtml(b.runs)}</p>`)
        } else {
          parts.push(`<p class="prose">${renderRunsHtml(b.runs)}</p>`)
        }
        break
      }
      case 'code': {
        parts.push(`<pre class="code-block"><code>${htmlEsc(b.text)}</code></pre>`)
        break
      }
      case 'table': {
        const thead =
          b.header && b.rows.length > 0
            ? `<thead><tr>${b.rows[0].map((cell) => `<th>${renderRunsHtml(cell)}</th>`).join('')}</tr></thead>`
            : ''
        const bodyRows = b.header ? b.rows.slice(1) : b.rows
        const tbody =
          bodyRows.length > 0
            ? `<tbody>${bodyRows
                .map((row) => `<tr>${row.map((cell) => `<td>${renderRunsHtml(cell)}</td>`).join('')}</tr>`)
                .join('')}</tbody>`
            : ''
        parts.push(`<table class="data-table">${thead}${tbody}</table>`)
        break
      }
    }
  }

  closeAllLists()
  return parts.join('\n')
}

function renderSectionParagraphsHtml(paragraphs: string[]): string {
  const parts: string[] = []
  let ownBullets: string[] = []

  const flushOwnBullets = (): void => {
    if (ownBullets.length === 0) return
    parts.push(`<ul class="bullet-list">${ownBullets.map((item) => `<li>${renderRunsHtml(parseInlineMarkup(item))}</li>`).join('')}</ul>`)
    ownBullets = []
  }

  for (const rawP of paragraphs) {
    const text = String(rawP || '').trim()
    if (!text) continue

    const ownBullet = /^[•▪▸]\s+/.exec(text)
    if (ownBullet) {
      ownBullets.push(text.slice(ownBullet[0].length))
      continue
    }
    flushOwnBullets()

    const blocks = parseMarkup(text)
    if (blocks && blocks.length > 0) {
      parts.push(renderBlocksHtml(blocks))
      continue
    }

    // Fallback when parseMarkup cannot carry the source verbatim: preserve raw text safely
    if (/^-\s+/.test(text)) {
      parts.push(`<p class="raw-bullet">${htmlEsc(text)}</p>`)
    } else {
      parts.push(`<p class="prose">${htmlEsc(text)}</p>`)
    }
  }

  flushOwnBullets()
  return parts.join('\n')
}

/**
 * Pure HTML builder for an academic paper/deliverable PDF.
 * Matches `statedFormat` (margins, font family, font size, line spacing, title page) with
 * print-CSS `@page` rules, strict HTML escaping, and zero external network requests.
 */
export function buildAcademicPdfHtml(bp: DeliverableBlueprint): string {
  const applies = bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project'
  const layout = applies ? docxLayoutFor(bp.statedFormat) : docxLayoutFor(null)

  const marginIn = layout.marginTwips > 0 ? layout.marginTwips / 1440 : DEFAULT_MARGIN_IN
  const marginCss = `${formatCssNum(marginIn)}in`

  const bodyFont = layout.font ? cssFontStack(layout.font) : DEFAULT_BODY_FONT_STACK
  const headingFont = layout.font ? bodyFont : DEFAULT_HEADING_FONT_STACK

  const bodySizePt = layout.sz !== null ? layout.sz / 2 : DEFAULT_BODY_SIZE_PT
  const titleSizePt = layout.sz !== null ? bodySizePt : 20
  const subtitleSizePt = layout.sz !== null ? bodySizePt : 11
  const h1SizePt = layout.sz !== null ? bodySizePt : 14
  const h2SizePt = layout.sz !== null ? bodySizePt : 12
  const refSizePt = layout.sz !== null ? bodySizePt : 10.5
  const codeSizePt = Math.max(8, bodySizePt - 1)

  const hasStatedSpacing = layout.line !== null
  const lineSpacing = hasStatedSpacing ? Math.round(((layout.line as number) / 240) * 100) / 100 : DEFAULT_LINE_SPACING
  const lineSpacingCss = formatCssNum(lineSpacing)

  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  })
  const subtitleLine = [bp.subtitle?.trim(), dateLabel].filter(Boolean).join('  ·  ')

  // Same effective section construction as buildDocxBuffer for 100% content parity
  const talkingPoints: DeliverableSectionSpec[] =
    bp.kind === 'video-script' && bp.sections.length > 0
      ? bp.slides
          .filter((s) => s.bullets.length > 0)
          .map((s) => ({ heading: s.heading, paragraphs: s.bullets.map((b) => `• ${b}`) }))
      : []
  const effectiveSections: DeliverableSectionSpec[] =
    bp.sections.length > 0
      ? [...talkingPoints, ...bp.sections]
      : bp.slides.map((s) => ({
          heading: s.heading,
          paragraphs: [
            ...(s.bullets.length > 0 ? s.bullets.map((b) => `• ${b}`) : []),
            ...(s.speakerNotes ? [s.speakerNotes] : [])
          ]
        }))

  const sectionsHtml = effectiveSections
    .map((sec) => {
      const headingHtml = htmlEsc(visiblePlainText(sec.heading))
      const bodyHtml = renderSectionParagraphsHtml(sec.paragraphs)
      return `<section class="paper-section">\n<h2 class="section-heading">${headingHtml}</h2>\n${bodyHtml}\n</section>`
    })
    .join('\n')

  // Embed publication-grade inline ECharts SVG figures and Rough.js process diagrams when
  // the blueprint carries structured quantitative tables or causal steps (100% offline CSP-safe).
  const figureBlocks: string[] = []
  for (const sl of bp.slides) {
    if (sl.tableRows && sl.tableRows.length >= 2 && figureBlocks.length < 2) {
      const spec = chartSpecFromTableRows(sl.tableRows, visiblePlainText(sl.heading))
      if (spec) {
        const svg = renderChartSvg(spec)
        if (svg) {
          figureBlocks.push(
            `<figure class="academic-figure">${svg}<figcaption>${htmlEsc(visiblePlainText(sl.heading))}</figcaption></figure>`
          )
        }
      }
    } else if (sl.steps && sl.steps.length >= 2 && sl.steps.length <= 4 && (sl.layout === 'diagram' || sl.layout === 'process') && figureBlocks.length < 2) {
      const svg = renderRoughProcessSvg(sl.steps)
      if (svg) {
        figureBlocks.push(
          `<figure class="academic-figure">${svg}<figcaption>${htmlEsc(visiblePlainText(sl.heading))}</figcaption></figure>`
        )
      }
    }
  }
  const figuresHtml = figureBlocks.length > 0 ? `<section class="paper-figures">\n${figureBlocks.join('\n')}\n</section>` : ''

  const citations = bp.citations
    .map((raw) => String(raw || '').replace(/^[•▪▸\-]\s*/, '').trim())
    .filter(Boolean)
  const referencesHtml =
    citations.length > 0
      ? [
          '<section class="references">',
          '<h2 class="section-heading">References</h2>',
          ...citations.map((cite) => `<p class="reference-entry">${renderRunsHtml(parseInlineMarkup(cite))}</p>`),
          '</section>'
        ].join('\n')
      : ''

  const titleHtml = htmlEsc(visiblePlainText(bp.title))
  const subtitleHtml = htmlEsc(visiblePlainText(subtitleLine))
  const headerClass = layout.titlePage ? 'title-block title-page' : 'title-block'

  const css = [
    `@page { size: 8.5in 11in; margin: ${marginCss}; }`,
    '* { box-sizing: border-box; }',
    'html, body { margin: 0; padding: 0; background: #ffffff; color: #1e293b; }',
    `body { font-family: ${bodyFont}; font-size: ${formatCssNum(bodySizePt)}pt; line-height: ${lineSpacingCss}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    '.title-block { border-bottom: 1.5pt solid #1e293b; padding-bottom: 8pt; margin-bottom: 16pt; }',
    '.title-block.title-page { border-bottom: none; padding-top: 2.2in; padding-bottom: 0; margin-bottom: 0; text-align: center; page-break-after: always; break-after: page; }',
    `.doc-title { font-family: ${headingFont}; font-size: ${formatCssNum(titleSizePt)}pt; font-weight: 700; color: #0f172a; margin: 0 0 ${hasStatedSpacing ? '0' : '4pt'} 0; line-height: ${hasStatedSpacing ? lineSpacingCss : '1.2'}; break-after: avoid; page-break-after: avoid; }`,
    `.doc-subtitle { font-family: ${headingFont}; font-size: ${formatCssNum(subtitleSizePt)}pt; font-style: italic; color: #475569; margin: 0; line-height: ${hasStatedSpacing ? lineSpacingCss : '1.25'}; }`,
    '.title-page .doc-subtitle { border-bottom: 1.5pt solid #1e293b; display: inline-block; padding: 0 18pt 8pt 18pt; }',
    `.section-heading { font-family: ${headingFont}; font-size: ${formatCssNum(h1SizePt)}pt; font-weight: 700; color: #0f172a; margin: ${hasStatedSpacing ? '0' : '16pt 0 6pt 0'}; padding-bottom: ${hasStatedSpacing ? '0' : '2pt'}; ${hasStatedSpacing ? '' : 'border-bottom: 0.75pt solid #cbd5e1;'} line-height: ${hasStatedSpacing ? lineSpacingCss : '1.25'}; break-after: avoid; page-break-after: avoid; }`,
    `.sub-heading { font-family: ${headingFont}; font-size: ${formatCssNum(h2SizePt)}pt; font-weight: 700; color: #0f172a; margin: ${hasStatedSpacing ? '0' : '11pt 0 5pt 0'}; line-height: ${hasStatedSpacing ? lineSpacingCss : '1.25'}; break-after: avoid; page-break-after: avoid; }`,
    `h1, h2, h3, h4 { break-after: avoid; page-break-after: avoid; }`,
    `p { margin: ${hasStatedSpacing ? '0' : '0 0 8pt 0'}; orphans: 2; widows: 2; }`,
    hasStatedSpacing ? 'p.prose { text-indent: 0.5in; }' : '',
    'p.raw-bullet { padding-left: 0.35in; text-indent: -0.18in; }',
    `ul, ol { margin: ${hasStatedSpacing ? '0' : '0 0 8pt 0'}; padding-left: 0.4in; }`,
    `li { margin: ${hasStatedSpacing ? '0' : '0 0 4pt 0'}; orphans: 2; widows: 2; }`,
    'blockquote { margin: 8pt 0 8pt 0.35in; padding: 2pt 0 2pt 10pt; border-left: 2pt solid #cbd5e1; color: #334155; break-inside: avoid; page-break-inside: avoid; }',
    'blockquote p { margin: 0; text-indent: 0; }',
    `code { font-family: ${MONO_FONT_STACK}; font-size: ${formatCssNum(codeSizePt)}pt; background: #f1f5f9; padding: 0.5pt 2.5pt; border-radius: 2pt; }`,
    `pre.code-block { font-family: ${MONO_FONT_STACK}; font-size: ${formatCssNum(codeSizePt)}pt; line-height: 1.35; background: #f8fafc; border: 0.75pt solid #e2e8f0; border-radius: 3pt; padding: 8pt 10pt; margin: 8pt 0; white-space: pre-wrap; word-break: break-word; break-inside: avoid; page-break-inside: avoid; }`,
    `pre.code-block code { font-family: ${MONO_FONT_STACK}; font-size: inherit; background: transparent; padding: 0; border-radius: 0; }`,
    `table.data-table { width: 100%; border-collapse: collapse; margin: 10pt 0; font-size: ${formatCssNum(Math.max(9, bodySizePt - 0.5))}pt; line-height: 1.3; break-inside: avoid; page-break-inside: avoid; }`,
    'table.data-table th, table.data-table td { border: 0.75pt solid #94a3b8; padding: 5pt 7pt; text-align: left; vertical-align: top; }',
    'table.data-table th { background: #f1f5f9; font-weight: 700; color: #0f172a; }',
    'a { color: #1d4ed8; text-decoration: underline; word-break: break-word; }',
    '.references { margin-top: ' + (hasStatedSpacing ? '0' : '16pt') + '; }',
    '.academic-figure { margin: 14pt 0; text-align: center; break-inside: avoid; page-break-inside: avoid; }',
    '.academic-figure svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }',
    '.academic-figure figcaption { font-size: 9.5pt; font-style: italic; color: #475569; margin-top: 4pt; }',
    `.reference-entry { font-size: ${formatCssNum(refSizePt)}pt; line-height: ${hasStatedSpacing ? lineSpacingCss : '1.25'}; margin: ${hasStatedSpacing ? '0' : '0 0 6pt 0'}; padding-left: 0.5in; text-indent: -0.5in; }`
  ]
    .filter(Boolean)
    .join('\n')

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\';">',
    `<title>${titleHtml}</title>`,
    `<style>\n${css}\n</style>`,
    '</head>',
    '<body>',
    `<header class="${headerClass}">`,
    `<h1 class="doc-title">${titleHtml}</h1>`,
    subtitleLine ? `<p class="doc-subtitle">${subtitleHtml}</p>` : '',
    '</header>',
    '<main>',
    sectionsHtml,
    figuresHtml,
    referencesHtml,
    '</main>',
    '</body>',
    '</html>'
  ]
    .filter(Boolean)
    .join('\n')
}

interface ElectronPdfRuntime {
  app?: typeof import('electron').app
  BrowserWindow?: typeof import('electron').BrowserWindow
}

function loadElectronRuntime(): ElectronPdfRuntime | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron') as unknown
    if (!mod || typeof mod !== 'object') return null
    return mod as ElectronPdfRuntime
  } catch {
    return null
  }
}

/** A rendered PDF, or why none was made in words safe to log (never the page: it holds the student's text). */
export type PdfRenderResult = { pdf: Buffer } | { error: string }

const RENDERER_UNAVAILABLE = 'PDF renderer unavailable in this environment'

/** Electron's load error names its Chromium code (`ERR_FAILED`); its message also carries the whole page address. */
function loadErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^ERR_[A-Z_]+$/.test(code) ? code : 'no error code'
}

/**
 * Renders self-contained HTML into a PDF via a hidden, sandboxed, JS-disabled Electron
 * `BrowserWindow`, or says why it made none: Electron is unavailable or not ready (e.g. plain Node
 * unit tests), the page did not load, or printing failed.
 *
 * No clock limits the render. The page is local (a data: address with scripts off; the HTML this app
 * builds for it loads nothing from outside), so nothing outside can hold it; Electron settles the
 * load and the print when they finish or fail, and when the renderer ends. A time limit only measured
 * how busy the computer was: on a Mac short of memory a render outran its 15 s limit and the PDF was
 * left out (docs/decisions.md, 2026-12-21).
 */
export async function renderHtmlToPdf(html: string, opts?: { landscape?: boolean }): Promise<PdfRenderResult> {
  const electron = loadElectronRuntime()
  if (!electron?.app || !electron?.BrowserWindow) return { error: RENDERER_UNAVAILABLE }
  if (typeof electron.app.isReady !== 'function' || !electron.app.isReady()) return { error: RENDERER_UNAVAILABLE }

  const landscape = opts?.landscape === true
  const renderHtml = landscape
    ? html.includes('</head>')
      ? html.replace('</head>', '<style>@page { size: 11in 8.5in; }</style></head>')
      : `${html}<style>@page { size: 11in 8.5in; }</style>`
    : html
  let win: InstanceType<typeof import('electron').BrowserWindow> | null = null
  try {
    win = new electron.BrowserWindow({
      show: false,
      width: landscape ? 1056 : 816,
      height: landscape ? 816 : 1056,
      webPreferences: {
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true
      }
    })

    try {
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(renderHtml)}`)
    } catch (err) {
      return { error: `The page for the PDF did not load (${loadErrorCode(err)})` }
    }

    let rawPdf: Buffer | Uint8Array
    try {
      rawPdf = await win.webContents.printToPDF({
        printBackground: true,
        pageSize: 'Letter',
        preferCSSPageSize: true,
        ...(landscape ? { landscape: true } : {}),
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
    } catch (err) {
      return { error: `The PDF was not printed (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})` }
    }
    const buf = Buffer.isBuffer(rawPdf) ? rawPdf : Buffer.from(rawPdf)
    return hasPdfMagicHeader(buf) ? { pdf: buf } : { error: 'The printed file is not a PDF' }
  } catch (err) {
    return { error: `The PDF window did not open (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})` }
  } finally {
    if (win) {
      try {
        if (!win.isDestroyed()) win.destroy()
      } catch {
        // Window already destroyed
      }
    }
  }
}

/** `renderHtmlToPdf`'s PDF, or null when it made none. */
export async function renderHtmlToPdfBuffer(html: string, opts?: { landscape?: boolean }): Promise<Buffer | null> {
  const rendered = await renderHtmlToPdf(html, opts)
  return 'pdf' in rendered ? rendered.pdf : null
}

/**
 * Exports a `DeliverableBlueprint` directly to a print-ready `.pdf` file on disk.
 * Never throws; returns `{ ok: false, error }` when rendering is unavailable or fails.
 */
export async function exportDeliverablePdf(
  bp: DeliverableBlueprint,
  outPath: string
): Promise<{ ok: boolean; path?: string; byteLength?: number; error?: string }> {
  try {
    const html = buildAcademicPdfHtml(bp)
    const rendered = await renderHtmlToPdf(html)
    if ('error' in rendered) return { ok: false, error: rendered.error }
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, rendered.pdf)
    return { ok: true, path: outPath, byteLength: rendered.pdf.length }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
