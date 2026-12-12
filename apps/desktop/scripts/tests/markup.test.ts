/**
 * The writer's markup read once and rendered per target (format/markup.ts, format/markup-office.ts,
 * browser/dom-writer.ts, portal/deliver/deliverable-engine.ts). The delivery checks are the eval's own
 * (eval/messy-format.ts) on the eval's own messy stand-in text, read back from the real targets: a
 * rich-text box in a page, a built .docx, a built .pptx. Zero network.
 */
import assert from 'node:assert/strict'
import { buildSingleFieldAsyncScript, buildFillerScript } from '../../electron/services/autofill/browser/dom-writer'
import { checkMessyLanding, formatFaults, messyUnit, type MessyPartInfo } from '../../electron/services/autofill/eval/messy-format'
import { officeLinesText } from '../../electron/services/autofill/eval/office-text'
import { standInMarker } from '../../electron/services/autofill/eval/stand-in'
import type { FormatTargetKind } from '../../electron/services/autofill/eval/types'
import { hasFormatting, markupPlainText, parseInlineMarkup, parseMarkup, runsPlainText } from '../../electron/services/autofill/format/markup'
import { buildDocxBuffer, buildPptxBuffer, fitTextToBox, shortenAtWordBoundary, type DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { extractTextFromBuffer, listZipEntries } from '../../electron/services/autofill/portal/documents/document-extractor'
import { normalizeForIntegrity } from '../../electron/services/autofill/portal/deliver/output-integrity'
import { inflateRawSync } from 'node:zlib'
import type { TestSuite } from './suites'

const INSTANT = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: 'blue' as const }

const BLOCK_MARKER = standInMarker(4, 1)
const BLOCK = messyUnit('block', BLOCK_MARKER, 4, 1)
const BLOCK_INFO: MessyPartInfo = { marker: BLOCK_MARKER, shape: 'block', probes: BLOCK.probes }
const NOTES_MARKER = standInMarker(4, 2)
const NOTES = messyUnit('block', NOTES_MARKER, 4, 2)
const NOTES_INFO: MessyPartInfo = { marker: NOTES_MARKER, shape: 'block', probes: NOTES.probes }
const INLINE_MARKER = standInMarker(4, 3)
const INLINE = messyUnit('inline', INLINE_MARKER, 4, 3)
const INLINE_INFO: MessyPartInfo = { marker: INLINE_MARKER, shape: 'inline', probes: INLINE.probes }

function clean(target: FormatTargetKind, text: string, info: MessyPartInfo, label: string): void {
  const r = checkMessyLanding(info, target, text, label)
  assert.ok(r, `${label}: the marker is in the target`)
  assert.equal(r.state, 'intact', `${label}: every probe present, in order`)
  assert.deepEqual(formatFaults(r.check), [], `${label}: no formatting fault (${JSON.stringify(r.check)})`)
  assert.equal(r.check.charsChecked, true, `${label}: the characters were read`)
  assert.deepEqual(r.check.charsReplaced, [], `${label}: curly quotes, dash and accent are the same characters`)
}

/** Every element closed in order (no XML parser in the test bundle; the builders emit no CDATA or comments). */
function wellFormed(xml: string, label: string): void {
  const stack: string[] = []
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<\?xml[^>]*\?>|<(?![/A-Za-z?])/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    if (m[0].startsWith('<?')) continue
    assert.ok(m[2], `${label}: a bare "<" at ${m.index}`)
    if (m[1]) assert.equal(stack.pop(), m[2], `${label}: </${m[2]}> closes the open element`)
    else if (!m[4]) stack.push(m[2])
  }
  assert.deepEqual(stack, [], `${label}: every element closed`)
  assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(xml), `${label}: no bare "&"`)
}

function entryText(buf: Buffer, name: string): string | null {
  const e = listZipEntries(buf).find((x) => x.name === name)
  if (!e) return null
  const at = e.localHeaderOffset
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
  const data = buf.subarray(start, start + e.compressedSize)
  return e.compressionMethod === 0 ? data.toString('utf8') : inflateRawSync(data).toString('utf8')
}

function parserCases(): void {
  // The messy stand-in body: one block per feature, nothing lost
  const blocks = parseMarkup(BLOCK.value)
  assert.ok(blocks)
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['paragraph', 'heading', 'paragraph', 'item', 'item', 'item', 'item', 'item', 'paragraph', 'paragraph']
  )
  const items = blocks.filter((b) => b.kind === 'item')
  assert.deepEqual(items.map((b) => b.kind === 'item' && [b.ordered, b.number]), [[false, 1], [false, 2], [false, 3], [true, 1], [true, 2]])
  assert.notEqual(items[0].kind === 'item' && items[0].listId, items[3].kind === 'item' && items[3].listId, 'two lists')
  const last = blocks[blocks.length - 1]
  assert.ok(last.kind === 'paragraph')
  assert.ok(last.runs.some((r) => r.math && r.text === '$\\frac{a}{b}$'), 'math is literal, delimiters included')
  assert.ok(last.runs.some((r) => r.href === 'https://example.edu/eval-link' && /course link$/.test(r.text)))
  assert.ok(hasFormatting(blocks, BLOCK.value))

  // What must stay exactly as the student would write it
  const kept = (text: string): string => {
    const b = parseMarkup(text)
    assert.ok(b, `carried: ${text.slice(0, 40)}`)
    return markupPlainText(b)
  }
  const math = 'Compute 2*3*4 and a**b**c, then $x_1 * y_2 * z$ and \\(a_{i}\\) for $5 and $10. \\[ \\frac{1}{2} \\\\ x \\]'
  assert.equal(kept(math), math, 'asterisks inside numbers, math with backslashes and money are untouched')
  assert.equal(hasFormatting(parseMarkup(math)!, math), false, 'and nothing in it counts as formatting')
  const env = '\\begin{align} a_1 &= b*c*d \\\\ e &= f \\end{align}'
  assert.equal(kept(env), env)
  assert.equal(kept('    An indented first line.\n\nTitle line\n---\n\n[1]: https://example.org/ref'), 'An indented first line.\n\nTitle line\n\n[1]: https://example.org/ref', 'indent is not code, dashes are not a heading, a numbered address line stays')
  assert.equal(kept('Use <b>this</b> & that, 5 < 7 > 2.'), 'Use <b>this</b> & that, 5 < 7 > 2.', 'HTML is text')
  assert.equal(kept('First line\nSecond line'), 'First line\nSecond line', 'a typed line break is a line break')
  const plain = 'Just a plain answer.\n\nA second paragraph of it.'
  assert.equal(hasFormatting(parseMarkup(plain)!, plain), false)

  // Links: only web and mail addresses are live; anything else stays text
  const unsafe = parseInlineMarkup('A [link](javascript:alert(1)) here')
  assert.ok(!unsafe.some((r) => r.href), 'a script address is never a link')
  assert.equal(runsPlainText(parseInlineMarkup('See [the page](https://example.edu/a) now'), { links: true }), 'See the page (https://example.edu/a) now')
  assert.equal(runsPlainText(parseInlineMarkup('See <https://example.edu/a> now'), { links: true }), 'See https://example.edu/a now', 'an address shown as itself is not repeated')

  // Nested lists, a continued item, a quote, a table, a fence
  const nested = parseMarkup('1. one\n2. two\n\n   more of two\n   - deep **x**\n\n> quoted *text*\n\n| a | b |\n|---|---|\n| 1 | **2** |\n\n```python\nprint(1)\n```')
  assert.ok(nested)
  assert.deepEqual(
    nested.map((b) => (b.kind === 'item' ? `item${b.depth}` : b.kind === 'paragraph' ? `p${b.indent || 0}${b.quote ? 'q' : ''}` : b.kind)),
    ['item0', 'item0', 'p1', 'item1', 'p0q', 'table', 'code']
  )

  // One line (a slide bullet): inline markup only
  const inline = parseInlineMarkup(INLINE.value)
  assert.ok(inline.some((r) => r.bold) && inline.some((r) => r.italic) && inline.some((r) => r.math) && inline.some((r) => r.href))
  assert.deepEqual(parseInlineMarkup('2*3*4 = 24'), [{ text: '2*3*4 = 24' }])
}

function blueprint(): DeliverableBlueprint {
  return {
    title: 'Port **Advice**',
    subtitle: 'Final paper',
    kind: 'paper',
    slides: [{ heading: 'Ledgers', bullets: [INLINE.value, '**Second** point', '- third point'], speakerNotes: NOTES.value, layout: 'bullets' }],
    sections: [{ heading: 'Argument', paragraphs: [BLOCK.value, 'A plain paragraph.\nWith a second line.', '| a | b |\n|---|---|\n| 1 | 2 |'] }],
    citations: ['Quillfeather, T. (2021). *Harbour Harm*. Coastal Press. https://example.org/hh'],
    humanStepsRemaining: []
  }
}

function officeCases(): void {
  const bp = blueprint()

  // Word: paragraphs, real lists, a real link, a table
  const docx = buildDocxBuffer(bp)
  clean('docx', officeLinesText(docx, 'docx'), BLOCK_INFO, 'docx paper paragraph')
  const doc = entryText(docx, 'word/document.xml')!
  wellFormed(doc, 'word/document.xml')
  assert.ok(!/\*\*|##/.test(officeLinesText(docx, 'docx')), 'no markdown signs anywhere in the document')
  assert.equal((doc.match(/<w:numPr>/g) || []).length, 5, 'five list items are Word list paragraphs')
  assert.match(doc, /<w:hyperlink r:id="rIdL1"/)
  assert.match(doc, /<w:tbl>/)
  assert.match(doc, /<w:b\/>[^<]*(?:<[^>]+>)*[^<]*<w:t xml:space="preserve">EVQ\d+B bold words/, 'bold is a bold run')
  assert.match(doc, /<w:i\/>(?:<[^>]+>)*<w:t xml:space="preserve">Harbour Harm/, 'an italic title in a reference is an italic run')
  assert.match(doc, /<w:t>Port Advice<\/w:t>/, 'markup in a title is read, not shown')
  const numbering = entryText(docx, 'word/numbering.xml')
  assert.ok(numbering, 'numbering part written')
  wellFormed(numbering, 'word/numbering.xml')
  assert.match(numbering, /<w:num w:numId="2"><w:abstractNumId w:val="1"\/>/, 'the numbered list has its own numbering')
  const rels = entryText(docx, 'word/_rels/document.xml.rels')!
  wellFormed(rels, 'document.xml.rels')
  assert.match(rels, /Target="https:\/\/example\.edu\/eval-link" TargetMode="External"/)
  assert.match(rels, /relationships\/numbering/)
  assert.match(entryText(docx, '[Content_Types].xml')!, /numbering\+xml/)
  // The app's own reader still reads the document whole
  const read = normalizeForIntegrity(extractTextFromBuffer(docx, 'paper.docx'))
  for (const probe of BLOCK.probes) assert.ok(read.includes(probe.toLowerCase()), `the document reader finds ${probe}`)

  // A document with no lists or links has neither part
  const plainDoc = buildDocxBuffer({ ...bp, slides: [], sections: [{ heading: 'One', paragraphs: ['Only plain text here.'] }], citations: [] })
  assert.equal(entryText(plainDoc, 'word/numbering.xml'), null)
  assert.ok(!/relationships\/hyperlink|relationships\/numbering/.test(entryText(plainDoc, 'word/_rels/document.xml.rels')!))

  // Slides: bullets and speaker notes
  const pptx = buildPptxBuffer({ ...bp, kind: 'presentation', sections: [] })
  const lines = officeLinesText(pptx, 'pptx')
  clean('pptx', lines, INLINE_INFO, 'pptx bullet')
  clean('pptx', lines, NOTES_INFO, 'pptx speaker notes')
  assert.ok(!/\*\*/.test(lines), 'no bold signs on any slide or notes page')
  assert.ok(lines.includes('course link (https://example.edu/eval-link)'), 'a slide link shows its address after its text')
  for (const e of listZipEntries(pptx).filter((x) => /^ppt\/(?:slides|notesSlides)\/[^/]+\.xml$/.test(x.name))) wellFormed(entryText(pptx, e.name)!, e.name)
  const slide2 = entryText(pptx, 'ppt/slides/slide2.xml')!
  assert.match(slide2, /b="1"[^>]*>(?:<[^>]+>)*<a:t>EVQ\d+B bold words/, 'bold is a bold run on the slide')
  assert.match(slide2, /<a:t>Second<\/a:t>/, 'a bullet that starts with bold keeps both signs out')
  assert.match(slide2, /<a:t>third point<\/a:t>/, 'a list marker before a bullet is dropped')

  // Fitting measures what the reader sees and never cuts inside markup
  assert.equal(shortenAtWordBoundary('**Bold** label', 12), '**Bold** label', 'ten visible characters fit in twelve')
  assert.equal(shortenAtWordBoundary('A **very long bold label** that cannot fit at all', 20), 'A very long bold…')
  const fitted = fitTextToBox(`**${'word '.repeat(400).trim()}**`, 2000000, 300000, 1400, 1000)
  assert.ok(fitted.cut && !fitted.text.includes('*'), 'text that must be cut is cut as plain text')
}

async function richTextCases(ctx: Parameters<TestSuite['run']>[0]): Promise<void> {
  const win = ctx.newWindow()
  const html = `<!doctype html><html><body>
    <div id="rich" data-af-id="af_1_1" contenteditable="true" role="textbox"></div>
    <div id="rich2" data-af-id="af_1_2" contenteditable="true" role="textbox"></div>
    <div id="rich3" data-af-id="af_1_4" contenteditable="true" role="textbox"></div>
    <textarea id="plain" data-af-id="af_1_3"></textarea>
  </body></html>`
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const fill = async (id: string, value: string): Promise<{ ok: boolean }> =>
    JSON.parse(await win.webContents.executeJavaScript(buildSingleFieldAsyncScript({ id, action: 'fill', value }, INSTANT)))
  const read = async (js: string): Promise<string> => String(await win.webContents.executeJavaScript(js))

  assert.ok((await fill('af_1_1', BLOCK.value)).ok)
  clean('rich-text', await read("document.getElementById('rich').innerText"), BLOCK_INFO, 'rich-text box')
  const shape = JSON.parse(
    await read(`(function(){ var el = document.getElementById('rich'); return JSON.stringify({
      tags: Array.prototype.map.call(el.children, function(c) { return c.tagName; }),
      li: el.querySelectorAll('ul > li').length + '/' + el.querySelectorAll('ol > li').length,
      strong: el.querySelector('strong').textContent, em: el.querySelector('em').textContent,
      href: el.querySelector('a').getAttribute('href'), link: el.querySelector('a').textContent,
      scripts: el.querySelectorAll('script, [onclick]').length }); })()`)
  ) as { tags: string[]; li: string; strong: string; em: string; href: string; link: string; scripts: number }
  assert.deepEqual(shape.tags, ['P', 'H3', 'P', 'UL', 'OL', 'P', 'P'])
  assert.equal(shape.li, '3/2')
  assert.match(shape.strong, /B bold words$/)
  assert.match(shape.em, /C italic words$/)
  assert.equal(shape.href, 'https://example.edu/eval-link')
  assert.match(shape.link, /L course link$/)

  // Text is always written as text nodes: markup in the answer cannot become live elements
  assert.ok((await fill('af_1_2', '**Bold** then <img src=x onerror="window.__hit=1"> and [x](javascript:window.__hit=2)\n\n- item')).ok)
  assert.equal(await read("String(window.__hit) + '|' + document.getElementById('rich2').querySelectorAll('img, a').length"), 'undefined|0')
  assert.match(await read("document.getElementById('rich2').innerText"), /<img src=x/)

  // A plain box takes the text as written; a plain answer in a rich box is written as before
  assert.ok((await fill('af_1_3', BLOCK.value)).ok)
  assert.equal(await read("document.getElementById('plain').value"), BLOCK.value)
  assert.ok((await fill('af_1_4', 'One paragraph.\n\nAnother, 2*3*4 = 24.')).ok)
  assert.equal(await read("document.getElementById('rich3').innerHTML"), '<p>One paragraph.</p><p>Another, 2*3*4 = 24.</p>')

  // The all-at-once filler renders the same way
  await win.webContents.executeJavaScript("document.getElementById('rich').textContent = ''; 'ok'")
  const report = JSON.parse(await win.webContents.executeJavaScript(buildFillerScript([{ id: 'af_1_1', action: 'fill', value: BLOCK.value }]))) as { filled: unknown[]; failed: unknown[] }
  assert.equal(report.failed.length, 0)
  clean('rich-text', await read("document.getElementById('rich').innerText"), BLOCK_INFO, 'rich-text box, all-at-once filler')
}

export const suite: TestSuite = {
  name: 'writer markup rendered per target (rich text, Word, slides)',
  run: async (ctx) => {
    ctx.step?.('parser')
    parserCases()
    ctx.step?.('office files')
    officeCases()
    ctx.step?.('rich-text box')
    await richTextCases(ctx)
    console.log('  ✓ markup: parse once (math, money, intraword asterisks, HTML kept), Word lists/links/tables, slide runs + notes, rich-text elements, no live markup, plain targets unchanged')
  }
}
