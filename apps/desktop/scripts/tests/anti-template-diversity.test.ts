/**
 * Anti-Template Diversity Tests (`anti-template-diversity.test.ts`):
 *  1. Grammatical anti-template detection in `prose-linter.ts` (triads, First/Second/Third
 *     signposting, "not just X, but Y" crutches, parallel openers).
 *  2. Multi-student `synthesizeStudentAngle` produces genuinely distinct `visualLanguage` AND
 *     `grammarStyle` across students (not just color swaps).
 *  3. Pure-Node `Rough.js` renderer (`rough-renderer.ts`) emits valid PNGs and vector SVG diagrams.
 *  4. All 4 zero-AI-card Visual Languages (`swiss-editorial`, `consulting-brief`,
 *     `whiteboard-sketch`, `photo-editorial`) render with 0 dropped items and distinct visual DNA.
 *  5. Custom `.pptx` Slide Master template injection (`pptx-automizer` via `template-injector.ts`)
 *     clones real slides and replaces dummy text cleanly with zero "Lorem ipsum" leakage.
 *  6. Paper PDF HTML (`pdf-exporter.ts`) embeds inline ECharts SVG + Rough.js process diagrams.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
import { lintAcademicProse } from '../../electron/services/autofill/portal/writing/prose-linter'
import { synthesizeStudentAngle, formatStudentAngleBlock } from '../../electron/services/autofill/portal/writing/student-angle'
import {
  renderRoughArrowPng,
  renderRoughBarPng,
  renderRoughBoxPng,
  renderRoughCirclePng,
  renderRoughProcessSvg,
  renderRoughUnderlinePng
} from '../../electron/services/autofill/portal/deliver/rough-renderer'
import {
  writeDeliverableFiles,
  maybeAttachPdfDeliverable,
  readDeliverableIntegrityReport,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { buildRichPptxBuffer } from '../../electron/services/autofill/portal/deliver/pptx-builder'
import { injectBlueprintIntoPptxTemplate } from '../../electron/services/autofill/portal/deliver/template-injector'
import { buildAcademicPdfHtml } from '../../electron/services/autofill/portal/deliver/pdf-exporter'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

function assertValidPngDataUri(uri: string, label: string): void {
  assert.ok(uri.startsWith('data:image/png;base64,'), `${label}: expected PNG data URI`)
  const buf = Buffer.from(uri.slice('data:image/png;base64,'.length), 'base64')
  assert.equal(buf[0], 0x89, `${label}: bad PNG header byte 0`)
  assert.equal(buf[1], 0x50, `${label}: bad PNG header byte 1`)
  assert.equal(buf[2], 0x4e, `${label}: bad PNG header byte 2`)
  assert.equal(buf[3], 0x47, `${label}: bad PNG header byte 3`)
  assert.ok(buf.length > 200, `${label}: PNG too small (${buf.length} B)`)
}

const SAMPLE_BP: DeliverableBlueprint = {
  title: 'Pacific Coastal Eco-Tours Strategy',
  subtitle: 'ECON-320-351',
  kind: 'presentation',
  slides: [
    {
      heading: 'Four market models compared side by side',
      sectionLabel: '1 · MARKET STRUCTURE',
      layout: 'comparison',
      steps: [
        { stepTitle: 'Perfect competition', detail: 'Identical products and price takers.' },
        { stepTitle: 'Monopolistic competition (Ours)', detail: 'Many tour firms with strong cultural differentiation.' },
        { stepTitle: 'Oligopoly', detail: 'Few dominant resort chains with heavy capital barriers.' },
        { stepTitle: 'Monopoly', detail: 'Single operator controlling an entire island.' }
      ],
      bullets: [],
      callout: 'Differentiation makes demand less elastic and grants modest pricing power.',
      speakerNotes: 'Our business fits monopolistic competition under the Week 6 framework.'
    },
    {
      heading: 'Sports events generate measurable net arrivals',
      sectionLabel: '2 · EVENT DEMAND',
      layout: 'chart-split',
      tableRows: [
        ['Event', 'Low estimate', 'High estimate'],
        ['Honolulu Marathon', '2183', '6519'],
        ['Pro Bowl', '5596', '6726'],
        ['Ironman Triathlon', '1880', '3583']
      ],
      bullets: [
        'Baumann et al. (2009) estimate net incremental visitor arrivals.',
        'Peak event weeks justify dynamic pricing.'
      ],
      speakerNotes: 'Look at the net arrival estimates from Baumann and colleagues.'
    },
    {
      heading: 'Wage floors rise while local hiring slows',
      sectionLabel: '3 · MACRO CONDITIONS',
      layout: 'metrics',
      metrics: [
        { value: '$16/hr', label: 'New minimum wage', detail: 'Effective Jan 1' },
        { value: '$18/hr', label: 'Scheduled 2028 floor', detail: 'State phase-in' },
        { value: '32,000', label: 'Affected workers', detail: 'Under $16/hr today' }
      ],
      bullets: [
        'Entry payroll climbs for check-in staff.',
        'Slower hiring reduces turnover friction.'
      ],
      speakerNotes: 'Rising wage floors meet a cooling labor market.'
    },
    {
      heading: 'One $2,000 check ripples across local vendors',
      sectionLabel: '4 · MULTIPLIER',
      layout: 'diagram',
      steps: [
        { stepTitle: 'Injection', detail: 'Households under $300,000 receive $2,000.' },
        { stepTitle: 'Direct', detail: 'Mainland families book canoe tours and rentals.' },
        { stepTitle: 'Indirect', detail: 'We buy more snacks and gear locally.' },
        { stepTitle: 'Induced', detail: 'Guides spend extra wages across local shops.' }
      ],
      bullets: [],
      speakerNotes: 'Tracing the Week 11 multiplier chain step by step.'
    },
    {
      heading: 'Overall verdict on exchange-rate exposure',
      sectionLabel: '5 · VERDICT',
      layout: 'statement',
      callout: 'A stronger dollar is mildly harmful because payroll stays local while travelers can fly abroad.',
      bullets: [
        'Imported gear savings stay modest relative to wages.',
        'Kamaʻāina pricing cushions weekday dips.'
      ],
      speakerNotes: 'Overall, exchange-rate risk leans modestly negative.'
    }
  ],
  sections: [],
  citations: [
    'Baumann, Robert W., et al. (2009). Bowling in Hawaii. Journal of Sports Economics.',
    'Bonham, Carl S., et al. (2006). Impact of 9/11 on Tourism in Hawaii. Journal of Travel Research.'
  ],
  humanStepsRemaining: ['Record presentation']
}

async function main(): Promise<void> {
  console.log('anti-template-diversity.test.ts')

  await test('prose-linter detects grammatical AI templates (First/Second/Third, triads, contrast crutches, parallel openers)', () => {
    const aiTemplateText = [
      'First, small businesses face rising payroll, tighter margins, and shifting demand. This highlights how labor markets work.',
      'Second, tourism is not just a revenue driver, but also a cultural bridge. This underscores the value of local reefs, strong hospitality, and clean beaches.',
      'Third, a strong dollar cuts both ways for operators, vendors, and guides. This demonstrates that exchange rates matter.'
    ].join(' ')
    const aiReport = lintAcademicProse(aiTemplateText)
    assert.equal(aiReport.sequentialSignpostFlag, true, 'Should catch First/Second/Third enumeration')
    assert.ok(aiReport.triadCount >= 3, `Should catch >= 3 triads, got ${aiReport.triadCount}`)
    assert.ok(aiReport.contrastFormulaCount >= 3, `Should catch contrast/meta crutches, got ${aiReport.contrastFormulaCount}`)
    assert.equal(aiReport.needsPolish, true, 'Formulaic AI prose must trigger polish')

    const humanText = [
      'Payroll goes up first for check-in staff earning close to $16 an hour.',
      'That squeeze does not stop at entry roles — experienced guides expect a proportional bump so pay stays fair.',
      'Still, fewer openings elsewhere make good guides easier to keep, which matters when your whole brand rests on storytelling.'
    ].join(' ')
    const humanReport = lintAcademicProse(humanText)
    assert.equal(humanReport.sequentialSignpostFlag, false)
    assert.equal(humanReport.contrastFormulaCount, 0)
    assert.ok(humanReport.score > aiReport.score + 20, `Human prose (${humanReport.score}) should vastly outscore AI template (${aiReport.score})`)
  })

  await test('synthesizeStudentAngle varies both visualLanguage and grammarStyle across students', () => {
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10']
    const plans = ids.map((studentId) =>
      synthesizeStudentAngle({
        course: 'ECON-320-351',
        title: 'Final Project Presentation',
        taskType: 'presentation',
        studentId
      })
    )
    const langs = new Set(plans.map((p) => p.visualLanguage))
    const grammars = new Set(plans.map((p) => p.grammarStyle))
    assert.ok(langs.size >= 4, `Expected >= 4 distinct visualLanguages across 10 students, got ${langs.size}: ${[...langs].join(', ')}`)
    assert.ok(grammars.size >= 4, `Expected >= 4 distinct grammarStyles across 10 students, got ${grammars.size}`)
    const block = formatStudentAngleBlock(plans[0])
    assert.ok(block.includes('GRAMMAR & SYNTAX:') && block.includes('ANTI-TEMPLATE GUARD:'))
  })

  await test('pure-Node Rough.js renderer generates crisp PNGs and SVG diagrams with zero native binaries', () => {
    assertValidPngDataUri(renderRoughBoxPng({ strokeHex: '1E293B', fillHex: 'FEF3C7' }), 'rough-box')
    assertValidPngDataUri(renderRoughCirclePng({ strokeHex: 'E85D4A' }), 'rough-circle')
    assertValidPngDataUri(renderRoughUnderlinePng({ strokeHex: '0F766E' }), 'rough-underline')
    assertValidPngDataUri(renderRoughArrowPng({ strokeHex: '1E293B' }), 'rough-arrow')
    assertValidPngDataUri(renderRoughBarPng({ widthPx: 220, heightPx: 36, strokeHex: '1E293B', fillHex: '0E7C86' }), 'rough-bar')

    const svg = renderRoughProcessSvg([
      { stepTitle: 'Injection', detail: 'Households get $2,000.' },
      { stepTitle: 'Direct', detail: 'Tour bookings rise.' }
    ])
    assert.ok(svg.startsWith('<svg') && svg.includes('<path d=') && svg.includes('Injection'))
  })

  await test('all 4 zero-AI-card Visual Languages render with 0 dropped items and genuine structural differences', async () => {
    const languages = ['swiss-editorial', 'consulting-brief', 'whiteboard-sketch', 'photo-editorial'] as const
    const mediaCounts: Record<string, number> = {}

    for (const lang of languages) {
      const dir = mkdtempSync(join(tmpdir(), `autofill-lang-${lang}-`))
      try {
        const sync = writeDeliverableFiles(SAMPLE_BP, 'ECON-320-351', undefined, { exactFolderPath: dir })
        const rich = await maybeAttachPdfDeliverable(SAMPLE_BP, sync, {
          course: 'ECON-320-351',
          themeId: 'coastal-ocean',
          visualLanguage: lang,
          allowNetworkMedia: false
        })
        const report = readDeliverableIntegrityReport(dir)
        assert.ok(report, `Integrity report missing for ${lang}`)
        const dropped = report.findings.filter((f) => f.bucket === 'D' && f.problem === 'dropped')
        assert.equal(dropped.length, 0, `${lang} dropped ${dropped.length} items: ${JSON.stringify(dropped)}`)

        const pptxPath = rich.files.find((f) => f.kind === 'pptx')!.path
        const zip = await JSZip.loadAsync(readFileSync(pptxPath))
        const mediaFiles = Object.keys(zip.files).filter((k) => k.startsWith('ppt/media/') && !zip.files[k].dir)
        mediaCounts[lang] = mediaFiles.length
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    // Swiss Editorial and Consulting Brief must have ZERO decorative icon PNG wallpaper!
    assert.equal(mediaCounts['swiss-editorial'], 0, `swiss-editorial should have 0 decorative icon images, got ${mediaCounts['swiss-editorial']}`)
    assert.equal(mediaCounts['consulting-brief'], 0, `consulting-brief should have 0 decorative icon images, got ${mediaCounts['consulting-brief']}`)
    // Whiteboard Sketch must embed real Rough.js hand-drawn PNG sketches!
    assert.ok(mediaCounts['whiteboard-sketch'] >= 8, `whiteboard-sketch should embed Rough.js PNG sketches, got ${mediaCounts['whiteboard-sketch']}`)
  })

  await test('pptx-automizer custom template injector clones real slides and strips dummy text cleanly', async () => {
    // Synthesize a clean 2-slide custom "student Canva/school" template `.pptx`
    const tpl = new PptxGenJS()
    tpl.layout = 'LAYOUT_WIDE'
    const cSlide = tpl.addSlide()
    cSlide.background = { color: '1F2937' }
    cSlide.addText('DUMMY COVER TITLE', { x: 1, y: 1.5, w: 10, h: 1.2, fontSize: 36, color: 'FFFFFF' })
    cSlide.addText('DUMMY COVER SUBTITLE', { x: 1, y: 3.2, w: 10, h: 0.8, fontSize: 18, color: 'CBD5E1' })

    const bSlide = tpl.addSlide()
    bSlide.background = { color: 'FFFBEB' }
    bSlide.addText('LOREM IPSUM HEADING', { x: 0.8, y: 0.6, w: 11, h: 0.8, fontSize: 26, bold: true, color: '111827' })
    bSlide.addText('LOREM IPSUM BODY PLACEHOLDER', { x: 0.8, y: 1.8, w: 11, h: 4.5, fontSize: 16, color: '374151' })

    const tplBuf = (await tpl.write({ outputType: 'nodebuffer' })) as Buffer
    const res = await injectBlueprintIntoPptxTemplate(tplBuf, SAMPLE_BP, 'ECON-320-351')
    assert.ok(res, 'Template injection must succeed')
    assert.equal(res.slideCount, 1 + SAMPLE_BP.slides.length + 1)

    const zip = await JSZip.loadAsync(res.buffer)
    const xmls = await Promise.all(
      Object.keys(zip.files)
        .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
        .map((k) => zip.files[k].async('string'))
    )
    const allText = xmls.join('\n')
    assert.ok(allText.includes('Pacific Coastal Eco-Tours Strategy'), 'Injected cover title missing')
    assert.ok(allText.includes('Sports events generate measurable net arrivals'), 'Injected content heading missing')
    assert.ok(allText.includes('References'), 'Injected References slide missing')
    assert.ok(!allText.includes('LOREM IPSUM'), 'Template dummy text must not leak into injected deck')

    // Also verify buildRichPptxBuffer routes through customTemplatePath cleanly
    const dir = mkdtempSync(join(tmpdir(), 'autofill-tpl-'))
    try {
      const tplFile = join(dir, 'my-template.pptx')
      writeFileSync(tplFile, tplBuf)
      const built = await buildRichPptxBuffer(SAMPLE_BP, { course: 'ECON-320-351', customTemplatePath: tplFile })
      assert.equal(built.usedCustomTemplate, true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await test('academic PDF exporter embeds inline ECharts SVG and Rough.js process figures into papers', () => {
    const html = buildAcademicPdfHtml({
      ...SAMPLE_BP,
      kind: 'paper',
      sections: [
        { heading: 'Introduction', paragraphs: ['This paper evaluates tourism dynamics in Hawaiʻi.'] }
      ]
    })
    assert.ok(html.includes('<figure class="academic-figure">'), 'Expected embedded academic figure')
    assert.ok(html.includes('<svg'), 'Expected inline crisp SVG chart/diagram in PDF HTML')
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
