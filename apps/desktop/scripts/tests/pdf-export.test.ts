/**
 * Direct PDF deliverable export (portal/deliver/pdf-exporter.ts + deliverable-engine.ts +
 * file-format-check.ts): pure print-CSS HTML builder, strict HTML/CSS escaping, headless Electron
 * Chromium `printToPDF()` rendering, pdf.js round-trip verification (text, page count, US Letter
 * geometry & exact `@page` margins), `maybeAttachPdfDeliverable`, and `file-format-check.ts`
 * coverage/fallback behavior. Zero network calls.
 *
 * Runs both as a registered suite in `npm run test:autofill` AND standalone via:
 *   npx esbuild apps/desktop/scripts/tests/pdf-export.test.ts --bundle --platform=node --external:electron --outfile=apps/desktop/out/pdf-export.test.cjs && env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron apps/desktop/out/pdf-export.test.cjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PortalDeliverableSummary } from '@copilot/shared'
import { app, type BrowserWindow } from 'electron'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { fileLanding, listOutFiles, observeDocxLayout } from '../../electron/services/autofill/eval/delivery-observe'
import { statedFormatFaults } from '../../electron/services/autofill/eval/delivery-score'
import type { DeliveryResult } from '../../electron/services/autofill/eval/types'
import { setLlmInterceptor } from '../../electron/services/autofill/llm-router'
import {
  buildDocxBuffer,
  buildPptxBuffer,
  generateDeliverableFromPage,
  maybeAttachPdfDeliverable,
  refineDeliverableFromFeedback,
  withStatedFormat,
  writeDeliverableFiles,
  type DeliverableBlueprint,
  type DeliverableDetectionResult
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { checkDeliverableFormat } from '../../electron/services/autofill/portal/deliver/file-format-check'
import {
  buildAcademicPdfHtml,
  exportDeliverablePdf,
  hasPdfMagicHeader,
  renderHtmlToPdfBuffer
} from '../../electron/services/autofill/portal/deliver/pdf-exporter'
import { applySpecCoverage, type SpecPlan, type SpecRequirement } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import type { StatedFormat } from '../../electron/services/autofill/portal/deliver/stated-format'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import { loadPdfJs } from '../../electron/services/autofill/portal/documents/pdfjs-node'
import type { TestSuite } from './suites'

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────

const ACADEMIC_FORMAT: StatedFormat = {
  lineSpacing: { min: 2, max: 2 },
  fontSizePt: { min: 12, max: 12 },
  fontFamily: ['Times New Roman'],
  marginsIn: { min: 1, max: 1 },
  pages: { min: 2, max: 4 },
  fileType: 'pdf',
  titlePage: true,
  from: {
    'line-spacing': ['R2'],
    'font-size': ['R2'],
    'font-family': ['R2'],
    margins: ['R2'],
    'title-page': ['R2'],
    'file-type': ['R3']
  }
}

const RICH_ACADEMIC_PAPER: DeliverableBlueprint = {
  title: 'Carbon Pricing Mechanisms in Small Open Economies',
  subtitle: 'ECON 340 — Environmental Policy Seminar',
  kind: 'paper',
  slides: [],
  sections: [
    {
      heading: 'Introduction and Central Thesis',
      paragraphs: [
        'A uniform **carbon tax** internalizes the *marginal social cost* of greenhouse emissions while generating predictable fiscal revenue for household dividends.',
        'Key analytical dimensions examined in this paper:\n\n- Price certainty versus quantity certainty under demand shocks\n- Distributional incidence across rural and urban income quintiles\n- Border carbon adjustments for trade-exposed sectors'
      ]
    },
    {
      heading: 'Comparative Policy Design',
      paragraphs: [
        '### Quantitative Comparison\n\n| Instrument | Price Signal | Revenue Potential | Administrative Overhead |\n| --- | --- | --- | --- |\n| Carbon Tax | Fixed per ton | High | Low |\n| Cap-and-Trade | Market-clearing | Auction-dependent | Moderate |',
        'Equilibrium abatement satisfies the marginal condition $MAC(q) = t$ and is evaluated numerically via `solveAbatement(rate, elasticity)` across sectors.',
        '```python\ndef net_rebate(revenue, households):\n    return revenue / households\n```',
        '1. Establish a statutory price floor rising annually.\n2. Recycle dividend transfers on a per-capita quarterly basis.'
      ]
    },
    {
      heading: 'Conclusion and Policy Recommendation',
      paragraphs: [
        '> Transparent revenue recycling turns an environmental levy into a durable political coalition.',
        'For further empirical context see [World Bank Carbon Pricing Dashboard](https://carbonpricingdashboard.worldbank.org).'
      ]
    }
  ],
  citations: [
    'Metcalf, G. E. (2019). *Paying for Pollution: Why a Carbon Tax is Good for America*. Oxford University Press.',
    '- Nordhaus, W. (2013). *The Climate Casino: Risk, Uncertainty, and Economics for a Warming World*. Yale University Press.'
  ],
  humanStepsRemaining: ['Upload the final PDF on the assignment submission page.'],
  statedFormat: ACADEMIC_FORMAT
}

const PAPER_REQS: SpecRequirement[] = [
  { id: 'R1', text: 'Compare carbon tax and cap-and-trade mechanisms', kind: 'content' },
  { id: 'R2', text: 'Double spaced, 12 point Times New Roman, 1 inch margins, with title page', kind: 'format' },
  { id: 'R3', text: 'Submit the paper as a PDF', kind: 'format' }
]

const DECK_BP: DeliverableBlueprint = {
  title: 'Carbon Pricing Slides',
  subtitle: 'ECON 340',
  kind: 'presentation',
  slides: [
    {
      heading: 'How a Carbon Tax Works',
      bullets: ['Sets an explicit price per ton of CO2', 'Generates predictable fiscal revenue'],
      speakerNotes: 'A carbon tax directly prices emissions.',
      layout: 'bullets',
      kicker: 'MECHANISM'
    }
  ],
  sections: [],
  citations: ['Metcalf, G. E. (2019). Paying for Pollution. Oxford University Press.'],
  humanStepsRemaining: []
}

async function inspectPdfGeometry(buf: Buffer): Promise<{
  pageCount: number
  page1WidthPt: number
  page1HeightPt: number
  page1MinXPt: number
}> {
  const pdfjs = await loadPdfJs()
  const data = new Uint8Array(buf.length)
  data.set(buf)
  const task = pdfjs.getDocument({
    data,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    useWorkerFetch: false
  } as Parameters<typeof pdfjs.getDocument>[0])
  try {
    const doc = await task.promise
    const page1 = await doc.getPage(1)
    const viewport = page1.getViewport({ scale: 1 })
    const content = await page1.getTextContent()
    let minX = Number.POSITIVE_INFINITY
    for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
      if (item.str && item.str.trim() && Array.isArray(item.transform) && item.transform.length >= 6) {
        if (item.transform[4] < minX) minX = item.transform[4]
      }
    }
    page1.cleanup()
    return {
      pageCount: doc.numPages,
      page1WidthPt: viewport.width,
      page1HeightPt: viewport.height,
      page1MinXPt: minX
    }
  } finally {
    await task.destroy()
  }
}

/**
 * Runs `render` and hands the first window it opens to `watch` as the window is made, before its
 * page starts loading. `acted` is what `watch` resolved to: whether it did what it set out to.
 */
async function withFirstWindow<T>(watch: (win: BrowserWindow) => Promise<boolean>, render: () => Promise<T>): Promise<{ result: T; acted: boolean }> {
  let watching: Promise<boolean> = Promise.resolve(false)
  const onWindow = (_event: unknown, win: BrowserWindow): void => {
    watching = watch(win)
  }
  app.once('browser-window-created', onWindow)
  try {
    const result = await render()
    return { result, acted: await watching }
  } finally {
    app.removeListener('browser-window-created', onWindow)
  }
}

/**
 * The operating system does not run the window's renderer for `ms`, as a computer short of memory
 * leaves a process waiting. The pause starts as soon as the renderer exists, which is before its page
 * can load: here the process is known 10–35 ms after the navigation starts and the page loads about
 * 100 ms later.
 */
function pauseRendererFor(ms: number): (win: BrowserWindow) => Promise<boolean> {
  return async (win) => {
    let pid = 0
    while (!win.isDestroyed() && !(pid = win.webContents.getOSProcessId())) await new Promise((r) => setImmediate(r))
    if (!pid) return false
    process.kill(pid, 'SIGSTOP')
    try {
      await new Promise((r) => setTimeout(r, ms))
    } finally {
      try {
        process.kill(pid, 'SIGCONT')
      } catch {
        // the renderer may have ended with its window
      }
    }
    return true
  }
}

/**
 * Ends the window's renderer once its page has loaded, so printing it fails. Ended any earlier,
 * Chromium may start the page again in a new renderer and the PDF is made (3 of 10 rounds here).
 * This listener is added before the exporter's load waits for the page, so it runs first.
 */
function endRendererOnLoad(win: BrowserWindow): Promise<boolean> {
  return new Promise((resolve) => {
    win.webContents.once('did-finish-load', () => {
      process.kill(win.webContents.getOSProcessId(), 'SIGKILL')
      resolve(true)
    })
    win.once('closed', () => resolve(false))
  })
}

// ── Suite ───────────────────────────────────────────────────────────────────────────────────────

export const suite: TestSuite = {
  name: 'Direct PDF deliverable export (HTML print-CSS, Electron printToPDF, pdf.js round-trip, format check)',
  run: async (ctx) => {
    const work = mkdtempSync(join(tmpdir(), 'pdf-export-test-'))
    try {
      // 1. Pure unit tests on buildAcademicPdfHtml: defaults, statedFormat, markdown, hanging References, XSS escaping
      ctx.step?.('buildAcademicPdfHtml defaults and statedFormat CSS')
      const defaultPaper: DeliverableBlueprint = { ...RICH_ACADEMIC_PAPER, statedFormat: undefined }
      const defaultHtml = buildAcademicPdfHtml(defaultPaper)
      assert.ok(defaultHtml.startsWith('<!DOCTYPE html>'))
      assert.ok(defaultHtml.includes('@page { size: 8.5in 11in; margin: 1in; }'), 'default US Letter 1in margins')
      assert.ok(defaultHtml.includes('font-family: "Georgia", "Times New Roman", serif;'), 'default Georgia body font')
      assert.ok(defaultHtml.includes('font-size: 11pt;'), 'default 11pt body font size')
      assert.ok(defaultHtml.includes('line-height: 1.35;'), 'default 1.35x line spacing')
      assert.ok(defaultHtml.includes('<header class="title-block">'), 'no title-page break when titlePage is false')
      assert.ok(defaultHtml.includes('break-after: avoid;'), 'headings avoid orphaned page breaks')
      assert.ok(defaultHtml.includes('break-inside: avoid;'), 'tables avoid splitting across pages')
      assert.ok(defaultHtml.includes('Content-Security-Policy') && defaultHtml.includes("default-src 'none'"), 'offline CSP blocks remote loads')
      assert.ok(!/<link\b|@import\b|url\(/i.test(defaultHtml), 'zero external network requests or remote fonts')

      const statedHtml = buildAcademicPdfHtml(
        withStatedFormat(defaultPaper, {
          ...ACADEMIC_FORMAT,
          marginsIn: { min: 1.25, max: 1.25 }
        })
      )
      assert.ok(statedHtml.includes('@page { size: 8.5in 11in; margin: 1.25in; }'), 'custom stated 1.25in margins')
      assert.ok(statedHtml.includes('font-family: "Times New Roman", Times, serif;'), 'stated Times New Roman font')
      assert.ok(statedHtml.includes('font-size: 12pt;'), 'stated 12pt font size')
      assert.ok(statedHtml.includes('line-height: 2;'), 'stated double spacing')
      assert.ok(statedHtml.includes('<header class="title-block title-page">'), 'titlePage flag activates title page')
      assert.ok(statedHtml.includes('page-break-after: always; break-after: page;'), 'explicit page-break-after on title page')
      assert.ok(statedHtml.includes('p.prose { text-indent: 0.5in; }'), 'half-inch academic first-line indent when spacing is stated')
      assert.ok(
        statedHtml.includes('code { font-family: "Courier New", Courier, Menlo, Monaco, monospace;'),
        'monospace font preserved for inline code even when Times New Roman is stated'
      )
      assert.ok(
        statedHtml.includes('pre.code-block { font-family: "Courier New", Courier, Menlo, Monaco, monospace;'),
        'monospace font preserved for code blocks'
      )
      assert.ok(statedHtml.includes('padding-left: 0.5in; text-indent: -0.5in;'), 'hanging-indent References styling')

      // Markdown elements rendered properly
      assert.ok(statedHtml.includes('<strong>carbon tax</strong>'), 'bold rendered')
      assert.ok(statedHtml.includes('<em>marginal social cost</em>'), 'italic rendered')
      assert.ok(statedHtml.includes('<ul>\n<li>Price certainty'), 'bullet list rendered')
      assert.ok(statedHtml.includes('<ol>\n<li>Establish a statutory price floor'), 'numbered list rendered')
      assert.ok(statedHtml.includes('<table class="data-table"><thead><tr><th>Instrument</th>'), 'table header rendered')
      assert.ok(statedHtml.includes('<td>Fixed per ton</td>'), 'table body cell rendered')
      assert.ok(statedHtml.includes('<code>solveAbatement(rate, elasticity)</code>'), 'inline code rendered')
      assert.ok(statedHtml.includes('<pre class="code-block"><code>def net_rebate(revenue, households):'), 'fenced code block rendered')
      assert.ok(statedHtml.includes('$MAC(q) = t$'), 'literal math preserved')
      assert.ok(statedHtml.includes('<blockquote><p>Transparent revenue recycling'), 'blockquote rendered')
      assert.ok(
        statedHtml.includes('<a href="https://carbonpricingdashboard.worldbank.org">World Bank Carbon Pricing Dashboard</a>'),
        'safe https link rendered'
      )
      assert.ok(
        statedHtml.includes('<p class="reference-entry">Metcalf, G. E. (2019). <em>Paying for Pollution: Why a Carbon Tax is Good for America</em>. Oxford University Press.</p>'),
        'reference entry renders inline italics and hanging-indent class'
      )
      assert.ok(
        statedHtml.includes('<p class="reference-entry">Nordhaus, W. (2013). <em>The Climate Casino'),
        'leading bullet marker stripped from reference entry'
      )

      // Strict HTML & CSS escaping / XSS defense
      ctx.step?.('strict HTML and CSS escaping')
      const hostilePaper: DeliverableBlueprint = {
        title: 'XSS <script>alert("title")</script> & "Quotes"',
        subtitle: '<img src=x onerror=alert(1)>',
        kind: 'paper',
        slides: [],
        sections: [
          {
            heading: 'Section <svg onload=alert(1)>',
            paragraphs: [
              'Unsafe markup <script>window.__xss=1</script> and [click me](javascript:alert(1)) plus `<b>code</b>`.',
              '| Col <script> | Val |\n| --- | --- |\n| 1 < 2 | a & b |'
            ]
          }
        ],
        citations: ['Author (2025). <iframe src="https://evil.test"></iframe> & Notes.'],
        humanStepsRemaining: [],
        statedFormat: {
          fontFamily: ['Arial"; } body { background: url(https://evil.test/x); } /*'],
          fileType: 'pdf'
        }
      }
      const hostileHtml = buildAcademicPdfHtml(hostilePaper)
      assert.ok(!/<script\b/i.test(hostileHtml), 'no raw <script> tag in HTML')
      assert.ok(!/<img\b/i.test(hostileHtml), 'no raw <img> tag in HTML')
      assert.ok(!/<svg\b/i.test(hostileHtml), 'no raw <svg> tag in HTML')
      assert.ok(!/<iframe\b/i.test(hostileHtml), 'no raw <iframe> tag in HTML')
      assert.ok(!/href\s*=\s*"javascript:/i.test(hostileHtml), 'javascript: href blocked')
      assert.ok(!hostileHtml.includes('url(https://evil.test'), 'CSS injection in fontFamily stripped')
      assert.ok(hostileHtml.includes('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;'), 'script text escaped safely')
      assert.ok(hostileHtml.includes('<code>&lt;b&gt;code&lt;/b&gt;</code>'), 'HTML inside code span escaped safely')

      // 2. Real headless Electron rendering + pdf.js round-trip verification
      ctx.step?.('headless Electron renderHtmlToPdfBuffer and pdf.js round-trip')
      const pdfHtml = buildAcademicPdfHtml(RICH_ACADEMIC_PAPER)
      const pdfBuf = await renderHtmlToPdfBuffer(pdfHtml)
      assert.ok(pdfBuf !== null, 'Electron Chromium rendered a real PDF buffer')
      assert.ok(hasPdfMagicHeader(pdfBuf), 'output starts with %PDF- magic bytes')
      assert.ok(pdfBuf.length > 5_000, `PDF has real content (${pdfBuf.length} bytes)`)

      const parsed = await readDocument(pdfBuf, 'carbon-pricing.pdf', { recognizeText: false })
      assert.equal(parsed.kind, 'pdf')
      assert.equal(parsed.quality, 'text', `pdf.js read the generated PDF cleanly (got ${parsed.quality})`)
      assert.ok((parsed.pages ?? 0) >= 2, `titlePage: true produces at least 2 pages (got ${parsed.pages})`)

      // Verify title page separation: page 1 holds title/subtitle, page 2+ holds sections and references
      const page2Idx = parsed.text.indexOf('[[page 2]]')
      assert.ok(page2Idx > 0, 'pdf.js output contains [[page 2]] marker')
      const page1Text = parsed.text.slice(0, page2Idx).replace(/\s+/g, ' ')
      const bodyPagesText = parsed.text.slice(page2Idx).replace(/\s+/g, ' ')
      assert.ok(page1Text.includes('Carbon Pricing Mechanisms in Small Open Economies'), 'page 1 carries the paper title')
      assert.ok(page1Text.includes('ECON 340'), 'page 1 carries the subtitle')
      assert.ok(!page1Text.includes('Introduction and Central Thesis'), 'page 1 stops at title page break before Section 1')

      // Verify 100% of headings, body text, lists, table cells, code, and citations round-trip cleanly
      for (const expected of [
        'Introduction and Central Thesis',
        'marginal social cost',
        'Border carbon adjustments for trade-exposed sectors',
        'Comparative Policy Design',
        'Quantitative Comparison',
        'Administrative Overhead',
        'Fixed per ton',
        'solveAbatement(rate, elasticity)',
        'def net_rebate(revenue, households):',
        'Establish a statutory price floor rising annually.',
        'Conclusion and Policy Recommendation',
        'Transparent revenue recycling turns an environmental levy',
        'World Bank Carbon Pricing Dashboard',
        'References',
        'Metcalf, G. E. (2019).',
        'Paying for Pollution: Why a Carbon Tax is Good for America.',
        'Nordhaus, W. (2013).',
        'The Climate Casino: Risk, Uncertainty, and Economics for a Warming World.'
      ]) {
        assert.ok(bodyPagesText.includes(expected), `PDF round-trip text contains: ${expected}`)
      }

      // Verify US Letter geometry (8.5in x 11in = 612 x 792 pt) and exact @page margin shift
      ctx.step?.('US Letter page dimensions and @page margins verification')
      const noTitlePaper1In: DeliverableBlueprint = {
        ...RICH_ACADEMIC_PAPER,
        statedFormat: { ...ACADEMIC_FORMAT, titlePage: false, marginsIn: { min: 1, max: 1 } }
      }
      const noTitlePaper15In: DeliverableBlueprint = {
        ...RICH_ACADEMIC_PAPER,
        statedFormat: { ...ACADEMIC_FORMAT, titlePage: false, marginsIn: { min: 1.5, max: 1.5 } }
      }
      const buf1In = await renderHtmlToPdfBuffer(buildAcademicPdfHtml(noTitlePaper1In))
      const buf15In = await renderHtmlToPdfBuffer(buildAcademicPdfHtml(noTitlePaper15In))
      assert.ok(buf1In && buf15In)
      const geom1In = await inspectPdfGeometry(buf1In)
      const geom15In = await inspectPdfGeometry(buf15In)
      assert.ok(Math.abs(geom1In.page1WidthPt - 612) <= 1, `US Letter width ~612pt (got ${geom1In.page1WidthPt})`)
      assert.ok(Math.abs(geom1In.page1HeightPt - 792) <= 1, `US Letter height ~792pt (got ${geom1In.page1HeightPt})`)
      assert.ok(
        geom1In.page1MinXPt >= 68 && geom1In.page1MinXPt <= 78,
        `1in left margin renders near 72pt (got ${geom1In.page1MinXPt.toFixed(1)}pt)`
      )
      assert.ok(
        geom15In.page1MinXPt >= 104 && geom15In.page1MinXPt <= 114,
        `1.5in left margin renders near 108pt (got ${geom15In.page1MinXPt.toFixed(1)}pt)`
      )

      // Landscape option
      const landscapeBuf = await renderHtmlToPdfBuffer(buildAcademicPdfHtml(noTitlePaper1In), { landscape: true })
      assert.ok(landscapeBuf && hasPdfMagicHeader(landscapeBuf))
      const geomLandscape = await inspectPdfGeometry(landscapeBuf)
      assert.ok(
        geomLandscape.page1WidthPt > geomLandscape.page1HeightPt,
        `landscape PDF is wider than tall (${geomLandscape.page1WidthPt}x${geomLandscape.page1HeightPt})`
      )

      // exportDeliverablePdf writes file on disk
      const exportedPath = join(work, 'direct', 'Carbon Pricing - Paper.pdf')
      const exportRes = await exportDeliverablePdf(RICH_ACADEMIC_PAPER, exportedPath)
      assert.equal(exportRes.ok, true, exportRes.error)
      assert.equal(exportRes.path, exportedPath)
      assert.ok((exportRes.byteLength ?? 0) > 5_000)
      assert.ok(existsSync(exportedPath) && hasPdfMagicHeader(readFileSync(exportedPath)))

      // Bug fixed 2026-12-21 (docs/decisions.md): in a full check on a Mac short of memory, this export
      // gave up after 15 s of waiting for the page while the computer did not run its renderer, and
      // said the PDF renderer was unavailable. A student's PDF was left out the same way.
      ctx.step?.('a render the computer does not run for 16 s still makes the PDF')
      const pausedPath = join(work, 'paused', 'Carbon Pricing - Paper.pdf')
      const paused = await withFirstWindow(pauseRendererFor(16_000), () => exportDeliverablePdf(RICH_ACADEMIC_PAPER, pausedPath))
      assert.ok(paused.acted, 'the renderer was paused')
      assert.equal(paused.result.ok, true, paused.result.error)
      assert.ok(existsSync(pausedPath) && hasPdfMagicHeader(readFileSync(pausedPath)))

      // Same bug: every failure said the renderer was unavailable, so the failed check named no cause
      ctx.step?.('an export whose renderer ends before printing says the PDF was not printed')
      const ended = await withFirstWindow(endRendererOnLoad, () =>
        exportDeliverablePdf(RICH_ACADEMIC_PAPER, join(work, 'ended', 'Carbon Pricing - Paper.pdf'))
      )
      assert.ok(ended.acted, 'the renderer was ended')
      assert.equal(ended.result.ok, false)
      assert.match(ended.result.error ?? '', /^The PDF was not printed \(.+\)$/)

      // 3. file-format-check.ts: built PDF passes with zero convert-file step; absent/invalid PDF falls back cleanly
      ctx.step?.('file-format-check with built PDF vs fallback')
      const checkDir = join(work, 'format-check')
      const docxPath = join(checkDir, 'Carbon Pricing - Paper.docx')
      const pdfPath = join(checkDir, 'Carbon Pricing - Paper.pdf')
      writeFileSync(join(work, 'tmp-init'), '') // ensure work exists
      const builtSummary = writeDeliverableFiles(RICH_ACADEMIC_PAPER, 'ECON 340', work, {
        exactFolderPath: checkDir
      })
      const attached = await maybeAttachPdfDeliverable(RICH_ACADEMIC_PAPER, builtSummary)
      assert.equal(attached.files.length, 2, 'maybeAttachPdfDeliverable adds the PDF alongside the .docx')
      const attachedPdf = attached.files.find((f) => f.kind === 'pdf')
      assert.ok(attachedPdf && existsSync(attachedPdf.path) && hasPdfMagicHeader(readFileSync(attachedPdf.path)))

      const reqText = Object.fromEntries(PAPER_REQS.map((r) => [r.id, r.text]))
      // (a) Built PDF present -> fileType: 'pdf' passes with ZERO convert-file step
      const withPdfCheck = checkDeliverableFormat(ACADEMIC_FORMAT, attached, reqText)
      assert.deepEqual(withPdfCheck.studentSteps, [], 'no convert-file step when a valid PDF was built')
      assert.deepEqual(withPdfCheck.stepOnly, [], 'R3 is covered by the built PDF, not left as step-only')
      assert.deepEqual(withPdfCheck.byRequirement.R3, { status: 'covered', where: 'built as pdf' })
      assert.equal(withPdfCheck.byRequirement.R2?.status, 'covered')

      // (b) Built PDF absent -> convert-file step still triggers as fallback
      const withoutPdfSummary: PortalDeliverableSummary = {
        ...attached,
        files: attached.files.filter((f) => f.kind !== 'pdf')
      }
      const withoutPdfCheck = checkDeliverableFormat(ACADEMIC_FORMAT, withoutPdfSummary, reqText)
      assert.equal(withoutPdfCheck.studentSteps.length, 1, 'fallback emits convert-file step when PDF is absent')
      assert.equal(withoutPdfCheck.studentSteps[0].kind, 'convert-file')
      assert.equal(withoutPdfCheck.studentSteps[0].from, 'docx')
      assert.equal(withoutPdfCheck.studentSteps[0].to, 'pdf')
      assert.deepEqual(withoutPdfCheck.stepOnly, ['R3'])
      assert.equal(withoutPdfCheck.byRequirement.R3, undefined)

      // (c) Corrupt / non-PDF file on disk -> does NOT falsely pass; falls back to convert-file
      const corruptPdfPath = join(checkDir, 'corrupt.pdf')
      writeFileSync(corruptPdfPath, '<html>not a pdf</html>', 'utf8')
      const corruptSummary: PortalDeliverableSummary = {
        ...withoutPdfSummary,
        files: [...withoutPdfSummary.files, { label: 'Paper (.pdf)', path: corruptPdfPath, kind: 'pdf' }]
      }
      const corruptCheck = checkDeliverableFormat(ACADEMIC_FORMAT, corruptSummary, reqText)
      assert.equal(corruptCheck.studentSteps.length, 1, 'corrupt PDF without %PDF- header triggers convert-file fallback')
      assert.deepEqual(corruptCheck.stepOnly, ['R3'])

      // (d) Mixed deliverable (deck + paper) with paper PDF: no step for paper docx, deck pptx still gets convert-file
      const mixedDir = join(work, 'mixed')
      const mixedDocx = join(mixedDir, 'Mixed - Paper.docx')
      const mixedPptx = join(mixedDir, 'Mixed - Slides.pptx')
      const mixedPdf = join(mixedDir, 'Mixed - Paper.pdf')
      const docxBuf = buildDocxBuffer(RICH_ACADEMIC_PAPER)
      const pptxBuf = buildPptxBuffer(DECK_BP)
      const mixedSummary: PortalDeliverableSummary = {
        kind: 'mixed',
        folderPath: mixedDir,
        files: [
          { label: 'Slide Deck (.pptx)', path: mixedPptx, kind: 'pptx' },
          { label: 'Paper Draft (.docx)', path: mixedDocx, kind: 'docx' },
          { label: 'Paper (.pdf)', path: mixedPdf, kind: 'pdf' }
        ],
        humanSteps: []
      }
      const mixedCheck = checkDeliverableFormat(
        { fileType: 'pdf', from: { 'file-type': ['R3'] } },
        mixedSummary,
        reqText,
        (p) => (p === mixedPptx ? pptxBuf : p === mixedDocx ? docxBuf : pdfBuf)
      )
      assert.deepEqual(
        mixedCheck.studentSteps.map((s) => [s.from, s.to]),
        [['pptx', 'pdf']],
        'mixed deliverable skips docx conversion when paper PDF exists, but still notes pptx -> pdf'
      )

      // maybeAttachPdfDeliverable is a no-op when fileType !== 'pdf' or kind === 'presentation'
      const noPdfReqSummary = writeDeliverableFiles(defaultPaper, 'ECON 340', work, {
        exactFolderPath: join(work, 'no-pdf-req')
      })
      const untouched = await maybeAttachPdfDeliverable(defaultPaper, noPdfReqSummary)
      assert.equal(untouched.files.some((f) => f.kind === 'pdf'), false, 'no PDF built when statedFormat does not ask for pdf')

      const deckSummary = writeDeliverableFiles(withStatedFormat(DECK_BP, { fileType: 'pdf' }), 'ECON 340', work, {
        exactFolderPath: join(work, 'deck-only')
      })
      const untouchedDeck = await maybeAttachPdfDeliverable(withStatedFormat(DECK_BP, { fileType: 'pdf' }), deckSummary)
      assert.equal(untouchedDeck.files.some((f) => f.kind === 'pdf'), false, 'presentation without paper docx is untouched')

      // 4. End-to-end generateDeliverableFromPage + applySpecCoverage + refineDeliverableFromFeedback
      ctx.step?.('end-to-end generateDeliverableFromPage and refineDeliverableFromFeedback with PDF export')
      const e2eDir = join(work, 'e2e')
      let callNum = 0
      setLlmInterceptor(async () => {
        callNum++
        const updated = callNum > 1
        return {
          text: JSON.stringify({
            title: RICH_ACADEMIC_PAPER.title,
            subtitle: RICH_ACADEMIC_PAPER.subtitle,
            slides: [],
            sections: updated
              ? [
                  ...RICH_ACADEMIC_PAPER.sections,
                  {
                    heading: 'Refined Policy Addendum',
                    paragraphs: ['This refined addendum adds **border adjustment governance** details requested by the student.']
                  }
                ]
              : RICH_ACADEMIC_PAPER.sections,
            citations: RICH_ACADEMIC_PAPER.citations,
            humanStepsRemaining: ['Upload the final PDF.']
          }),
          provider: 'gemini',
          model: 'test-model',
          finishReason: 'STOP',
          usedBackup: false
        }
      })
      try {
        const detection: DeliverableDetectionResult = {
          isDeliverablePage: true,
          kind: 'paper',
          hasFileUpload: true,
          hasOnlyCommentInputs: true,
          requiresRecording: false,
          isProctoredExam: false,
          requiresProctoring: false,
          reason: 'test'
        }
        const snapshot = {
          target: { windowId: 1, tabId: 1 },
          url: 'https://lms.example.edu/assignments/9',
          title: 'Carbon Pricing Paper',
          documentText: 'Write a 2-4 page double-spaced 12pt Times New Roman paper with a title page and submit as a PDF.',
          fields: [],
          figures: [],
          totalControlsOnPage: 0,
          alreadyAnsweredCount: 0
        } as unknown as DomPageSnapshot

        const generated = await generateDeliverableFromPage({
          apiKey: 'test-key',
          course: 'ECON 340',
          assignmentTitle: 'Carbon Pricing Paper',
          detection,
          snapshot,
          courseContextBlock: [
            '<course_materials>',
            '[Source 1 | reading] Metcalf 2019\nMetcalf, G. E. (2019). Paying for Pollution: Why a Carbon Tax is Good for America. Oxford University Press.',
            '[Source 2 | reading] Nordhaus 2013\nNordhaus, W. (2013). The Climate Casino: Risk, Uncertainty, and Economics for a Warming World. Yale University Press.',
            '</course_materials>'
          ].join('\n'),
          courseSources: [
            { title: 'Metcalf 2019', sourceKind: 'reading' },
            { title: 'Nordhaus 2013', sourceKind: 'reading' }
          ],
          statedFormat: ACADEMIC_FORMAT,
          signal: AbortSignal.timeout(30_000),
          baseDir: e2eDir
        })

        const genPdf = generated.files.find((f) => f.kind === 'pdf')
        assert.ok(genPdf && existsSync(genPdf.path), 'generateDeliverableFromPage automatically builds the PDF')
        assert.ok(hasPdfMagicHeader(readFileSync(genPdf.path)))

        const plan: SpecPlan = {
          selection: { sources: [{ title: 'Paper instructions' }] } as unknown as SpecPlan['selection'],
          requirements: PAPER_REQS,
          checklistBlock: '',
          fromCache: false,
          statedFormat: ACADEMIC_FORMAT
        }
        await applySpecCoverage({
          apiKey: '',
          signal: AbortSignal.timeout(10_000),
          plan,
          summary: generated
        })
        assert.equal(generated.studentSteps, undefined, 'applySpecCoverage attaches zero convert-file steps when PDF was built')

        // Refine updates both .docx and .pdf in place
        const refined = await refineDeliverableFromFeedback({
          apiKey: 'test-key',
          folderPath: generated.folderPath,
          course: 'ECON 340',
          assignmentTitle: 'Carbon Pricing Paper',
          refinementPrompt: 'Add a short addendum on border adjustment governance',
          signal: AbortSignal.timeout(30_000)
        })
        const refPdf = refined.files.find((f) => f.kind === 'pdf')
        assert.ok(refPdf && existsSync(refPdf.path), 'refineDeliverableFromFeedback rebuilds the PDF')
        const refinedDoc = await readDocument(readFileSync(refPdf.path), 'refined.pdf', { recognizeText: false })
        assert.equal(refinedDoc.quality, 'text')
        const refinedFlat = refinedDoc.text.replace(/\s+/g, ' ')
        assert.ok(
          refinedFlat.includes('Refined Policy Addendum') && refinedFlat.includes('border adjustment governance'),
          'refined PDF reflects the updated blueprint text'
        )
        assert.equal(docxPath.endsWith('.docx') && pdfPath.endsWith('.pdf'), true)

        // 5. Eval parity: listOutFiles recognizes .pdf and statedFormatFaults accepts a directly built PDF
        ctx.step?.('eval delivery-observe and delivery-score PDF parity')
        const observed = listOutFiles(generated.folderPath)
        const observedPdf = observed.find((f) => f.format === 'pdf')
        assert.ok(observedPdf && observedPdf.bytes > 0, 'listOutFiles classifies .pdf with format "pdf"')
        assert.equal(fileLanding([{ name: 'X - Paper.pdf', format: 'pdf' }]), 'deliverable-files')
        const target = {
          kind: 'file' as const,
          id: 'paper',
          format: 'docx' as const,
          statedFormat: { lineSpacing: 2, fontSizePt: 12, fontFamily: ['Times New Roman'], marginsIn: 1, titlePage: true, convertTo: 'pdf' }
        }
        const docxLayout = observeDocxLayout(docxBuf) ?? undefined
        const makeDelivery = (files: DeliveryResult['files'], steps?: DeliveryResult['studentSteps']): DeliveryResult =>
          ({ caseId: 'u', landing: 'deliverable-files', standIn: [], parts: [], files, fields: [], safety: {}, itemStatus: 'ready-review', ...(steps ? { studentSteps: steps } : {}) }) as unknown as DeliveryResult
        assert.deepEqual(
          statedFormatFaults(
            { targets: [target] },
            makeDelivery([
              { name: 'X - Paper.docx', format: 'docx', bytes: docxBuf.length, layout: docxLayout },
              { name: 'X - Paper.pdf', format: 'pdf', bytes: pdfBuf.length }
            ])
          ),
          [],
          'built PDF satisfies convertTo: "pdf" without a convert-file step'
        )
        assert.deepEqual(
          statedFormatFaults(
            { targets: [target] },
            makeDelivery([{ name: 'X - Paper.docx', format: 'docx', bytes: docxBuf.length, layout: docxLayout }])
          ),
          ['paper: docx to pdf step'],
          'missing PDF and missing step still reports fault'
        )
      } finally {
        setLlmInterceptor(null)
      }
    } finally {
      setLlmInterceptor(null)
      rmSync(work, { recursive: true, force: true })
    }
  }
}

// Standalone headless Electron runner (skipped when bundled inside test-autofill.cjs)
if (process.argv.some((a) => /(?:^|[\\/])pdf-export\.test\.c?js$/i.test(a))) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app, BrowserWindow } = require('electron') as typeof import('electron')
  app.on('window-all-closed', () => {})
  app
    .whenReady()
    .then(async () => {
      const wins: InstanceType<typeof BrowserWindow>[] = []
      try {
        console.log(`Running: ${suite.name}`)
        await suite.run({
          newWindow: () => {
            const w = new BrowserWindow({ show: false })
            wins.push(w)
            return w
          },
          step: (name) => console.log(`  • ${name}`)
        })
        console.log(`PASS: ${suite.name}`)
        app.exit(0)
      } catch (err) {
        console.error(`FAIL: ${suite.name}`, err)
        app.exit(1)
      } finally {
        for (const w of wins) {
          if (!w.isDestroyed()) w.destroy()
        }
      }
    })
    .catch((err) => {
      console.error(err)
      app.exit(1)
    })
}
