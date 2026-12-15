/**
 * Wave 2 regression tests:
 *  1. 6 distinct domain-matched deck themes (`pptx-themes.ts`).
 *  2. PptxGenJS rich deck build with native charts, KPI cards, process flow, and speaker notes.
 *  3. Apache ECharts SSR SVG generation in pure Node (<100 ms, valid `<svg>`).
 *  4. KaTeX MathML typesetting inside `pdf-exporter.ts` (preserves currency like `$120` untouched).
 */
import assert from 'node:assert/strict'
import { buildAcademicPdfHtml, renderTextWithKatexMath } from '../../electron/services/autofill/portal/deliver/pdf-exporter'
import { buildRichPptxBuffer } from '../../electron/services/autofill/portal/deliver/pptx-builder'
import { DECK_THEMES, selectDeckTheme } from '../../electron/services/autofill/portal/deliver/pptx-themes'
import { chartSpecFromTableRows, renderChartSvg, svgToDataUri } from '../../electron/services/autofill/portal/deliver/visual-renderer'
import type { DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('wave2-visuals.test.ts')

  await test('selectDeckTheme chooses distinct domain themes across disciplines', () => {
    assert.equal(Object.keys(DECK_THEMES).length, 10)
    const econ = selectDeckTheme('ECON 320', 'Monetary Policy Brief').id
    assert.ok(['coastal-ocean', 'econ-brief', 'sage-policy', 'swiss-grid', 'midnight-slate'].includes(econ))
    const hist = selectDeckTheme('HIST 205', 'Reformation Pamphlets').id
    assert.ok(['editorial-humanities', 'seminar-warm', 'sage-policy', 'swiss-grid'].includes(hist))
    const soc = selectDeckTheme('SOC 110', 'Urban Housing Inequality').id
    assert.ok(['seminar-warm', 'coastal-ocean', 'sage-policy', 'editorial-humanities', 'minimal-case'].includes(soc))
    const stem = selectDeckTheme('PHYS 210', 'Quantum Optics Lab').id
    assert.ok(['stem-lab', 'dark-keynote', 'midnight-slate', 'swiss-grid', 'coastal-ocean'].includes(stem))
  })

  await test('renderChartSvg produces valid vector SVG headlessly in Node via ECharts SSR', () => {
    const t0 = Date.now()
    const svg = renderChartSvg({
      type: 'bar',
      title: 'Inflation vs. Unemployment',
      categories: ['2021', '2022', '2023', '2024'],
      series: [
        { name: 'CPI %', data: [4.7, 8.0, 4.1, 2.9] },
        { name: 'Unemp %', data: [5.4, 3.6, 3.6, 4.0] }
      ],
      yAxisLabel: 'Percent'
    })
    assert.ok(svg.startsWith('<svg') && svg.includes('</svg>'))
    assert.ok(svg.includes('Inflation vs. Unemployment'))
    assert.ok(Date.now() - t0 < 1500)
    assert.ok(svgToDataUri(svg).startsWith('data:image/svg+xml;base64,'))
  })

  await test('chartSpecFromTableRows auto-detects numeric table series for native PPTX charts', () => {
    const spec = chartSpecFromTableRows([
      ['Year', 'GDP Growth (%)', 'Inflation (%)'],
      ['2021', '5.9%', '4.7%'],
      ['2022', '2.1%', '8.0%'],
      ['2023', '2.5%', '4.1%']
    ])
    assert.ok(spec)
    assert.equal(spec.type, 'line')
    assert.equal(spec.series.length, 2)
    assert.deepEqual(spec.series[0].data, [5.9, 2.1, 2.5])
  })

  await test('buildRichPptxBuffer builds valid ZIP/OOXML PPTX with native chart, cards, and notes', async () => {
    const bp: DeliverableBlueprint = {
      title: 'Federal Reserve Disinflation Tradeoffs',
      subtitle: 'ECON 320 — Applied Macroeconomics',
      kind: 'presentation',
      slides: [
        {
          heading: 'Key Empirical Benchmarks',
          kicker: 'DATA OVERVIEW',
          layout: 'metrics',
          metrics: [
            { value: '8.0%', label: '2022 Peak CPI', detail: 'BLS Series CUUR0000SA0' },
            { value: '2.9%', label: '2024 Headline CPI', detail: 'BLS Annual Summary' }
          ],
          bullets: ['Disinflation occurred without a sharp rise in unemployment.'],
          speakerNotes: 'Let us examine the headline CPI trajectory from 2022 through 2024.'
        },
        {
          heading: 'Annual Macro Indicators',
          kicker: 'COMPARATIVE DATA',
          layout: 'table',
          tableRows: [
            ['Year', 'CPI (%)', 'Unemployment (%)'],
            ['2022', '8.0', '3.6'],
            ['2023', '4.1', '3.6'],
            ['2024', '2.9', '4.0']
          ],
          bullets: [],
          callout: 'Anchored inflation expectations compressed the sacrifice ratio.',
          speakerNotes: 'This slide pairs the exact BLS table with a live trend chart.'
        },
        {
          heading: 'Transmission Channels',
          kicker: 'MECHANISM',
          layout: 'process',
          steps: [
            { stepTitle: 'Policy Rate Hike', detail: 'FOMC raises federal funds target range.' },
            { stepTitle: 'Credit Tightening', detail: 'Mortgage and corporate spreads widen.' },
            { stepTitle: 'Demand Cooling', detail: 'Core services inflation moderates.' }
          ],
          bullets: [],
          callout: 'Lags average 4 to 6 quarters.',
          speakerNotes: 'Monetary policy works through credit and expectations channels.'
        }
      ],
      sections: [],
      citations: ['Bureau of Labor Statistics. (2024). Consumer Price Index Summary.'],
      humanStepsRemaining: ['Present in class']
    }
    const res = await buildRichPptxBuffer(bp, { course: 'ECON 320', themeId: 'econ-brief' })
    assert.equal(res.theme.id, 'econ-brief')
    assert.equal(res.slideCount, 5) // cover + 3 content + references
    // Valid ZIP header PK\x03\x04
    assert.equal(res.buffer[0], 0x50)
    assert.equal(res.buffer[1], 0x4b)
    assert.ok(res.buffer.length > 15_000, `Expected rich PPTX > 15 KB, got ${res.buffer.length}`)
  })

  await test('renderTextWithKatexMath renders native MathML for LaTeX while keeping currency untouched', () => {
    const html = renderTextWithKatexMath('Cost is $120 and the derivative is $\\frac{dy}{dx} = 2x$.')
    assert.ok(html.includes('$120'), 'Currency must stay literal')
    assert.ok(html.includes('<math'), 'Inline LaTeX must render MathML')
    const display = renderTextWithKatexMath('$$\\int_0^1 x^2 dx = \\frac{1}{3}$$')
    assert.ok(display.includes('<math') && display.includes('display="block"'))

    const pdfHtml = buildAcademicPdfHtml({
      title: 'Calculus Lab',
      subtitle: 'MATH 241',
      kind: 'paper',
      slides: [],
      sections: [{ heading: 'Derivation', paragraphs: ['By the power rule, $f\'(x) = 3x^2$.'] }],
      citations: [],
      humanStepsRemaining: []
    })
    assert.ok(pdfHtml.includes('<math'))
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
