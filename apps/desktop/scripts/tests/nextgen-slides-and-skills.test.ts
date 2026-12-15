/**
 * Next-Gen Global Skill Packs, Icon Library, Strict Photo Guard, Executive Slide Primitives,
 * Keynote-Safe Vector Charts & Multi-Student Visual Differentiation Tests.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import {
  computePresentationPacing,
  buildTaskSkillPack
} from '../../electron/services/autofill/portal/writing/skill-packs'
import {
  renderIconPngDataUri,
  resolveSlideIcon
} from '../../electron/services/autofill/portal/deliver/icon-library'
import { isRelevantWikimediaResult } from '../../electron/services/autofill/portal/deliver/visual-renderer'
import { DECK_THEMES } from '../../electron/services/autofill/portal/deliver/pptx-themes'
import { synthesizeStudentAngle } from '../../electron/services/autofill/portal/writing/student-angle'
import {
  writeDeliverableFiles,
  maybeAttachPdfDeliverable,
  readDeliverableIntegrityReport,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { gradePptxBuffer } from '../../electron/services/autofill/quality/quality-grader'
import { buildRichPptxBuffer } from '../../electron/services/autofill/portal/deliver/pptx-builder'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('nextgen-slides-and-skills.test.ts')

  await test('computePresentationPacing scales naturally to talk duration, rubric slides, and requirement count', () => {
    const p15 = computePresentationPacing({
      pageText: 'Record a 10-15 minute presentation covering every section of the rubric.',
      requirementCount: 16
    })
    assert.ok(p15.minSlides >= 11 && p15.maxSlides <= 18, `Expected 11-18 slides for 10-15m talk, got ${p15.minSlides}-${p15.maxSlides}`)
    assert.ok(p15.summaryLine.includes('10–15-minute'))

    const p5 = computePresentationPacing({
      pageText: 'Prepare a 5 minute talk summarizing your lab.',
      requirementCount: 4
    })
    assert.ok(p5.minSlides >= 5 && p5.maxSlides <= 8, `Expected 5-8 slides for 5m talk, got ${p5.minSlides}-${p5.maxSlides}`)

    const explicit = computePresentationPacing({
      statedFormat: { slides: { min: 14, max: 16 } },
      requirementCount: 6
    })
    assert.equal(explicit.minSlides, 14)
    assert.equal(explicit.maxSlides, 16)

    const manyReqs = computePresentationPacing({ requirementCount: 15 })
    assert.ok(manyReqs.minSlides >= 10 && manyReqs.maxSlides >= 14, `High requirement count should scale slides, got ${manyReqs.minSlides}-${manyReqs.maxSlides}`)
  })

  await test('buildTaskSkillPack emits concise offline craft packs across all deliverable kinds', () => {
    for (const kind of ['presentation', 'paper', 'video-script', 'study-guide', 'discussion'] as const) {
      const pack = buildTaskSkillPack({
        kind,
        pacing: kind === 'presentation' ? computePresentationPacing({ requirementCount: 12 }) : undefined
      })
      assert.ok(pack.includes('<craft_skill_pack'), `Missing skill pack tag for ${kind}`)
      assert.ok(pack.length > 200 && pack.length < 3000, `Skill pack for ${kind} should stay lean, got ${pack.length} chars`)
    }
    const deckPack = buildTaskSkillPack({ kind: 'presentation' })
    assert.ok(deckPack.includes('"roadmap"') && deckPack.includes('"timeline"') && deckPack.includes('"comparison"'))
  })

  await test('offline vector-to-PNG icon library produces valid PNGs and smart domain icons', () => {
    const uri = renderIconPngDataUri('waves', '0E7490', 'E0F2FE')
    assert.ok(uri.startsWith('data:image/png;base64,'))
    const raw = Buffer.from(uri.slice('data:image/png;base64,'.length), 'base64')
    // Valid PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    assert.equal(raw[0], 0x89)
    assert.equal(raw[1], 0x50)
    assert.equal(raw[2], 0x4e)
    assert.equal(raw[3], 0x47)
    assert.ok(raw.length > 150, `Expected non-empty PNG, got ${raw.length} bytes`)

    assert.equal(resolveSlideIcon('dollar', 'Anything'), 'dollar')
    assert.equal(resolveSlideIcon(undefined, 'Tourism timeline 2001 to 2025'), 'clock')
    assert.equal(resolveSlideIcon(undefined, 'Strong U.S. dollar exchange rate impact'), 'dollar')
    assert.equal(resolveSlideIcon(undefined, 'Ocean reef conservation and coral ecology'), 'waves')
    assert.equal(resolveSlideIcon(undefined, 'Market structure comparison across four models'), 'scale')
  })

  await test('strict Wikimedia photo relevance guard rejects off-topic photos and accepts exact place matches', () => {
    assert.equal(
      isRelevantWikimediaResult(
        'Koolau Mountains Kaneohe Bay Oahu Hawaii',
        'Koʻolau Range',
        'Koolau_Mountains_from_Kaneohe_Bay.jpg'
      ),
      true
    )
    assert.equal(
      isRelevantWikimediaResult(
        'outrigger canoe Kaneohe Bay Oahu',
        'Outrigger canoe',
        'Hawaiian_outrigger_canoe_Oahu.jpg'
      ),
      true
    )
    // Must reject the exact off-topic failures previously seen in live runs
    assert.equal(
      isRelevantWikimediaResult(
        'Higher costs steadier staff choosier guests',
        'Permian Basin (North America)',
        'Permian_Basin_map.png'
      ),
      false
    )
    assert.equal(
      isRelevantWikimediaResult(
        'Hawaiʻi minimum wage tourism payroll',
        'Silicon Valley',
        'Silicon_Valley_map.svg'
      ),
      false
    )
    assert.equal(
      isRelevantWikimediaResult(
        'Honolulu Waikiki beach tourism',
        'Venice Grand Canal Italy',
        'Venice_canal.jpg'
      ),
      false
    )
  })

  await test('all new executive slide layouts render with 0 dropped items, embedded icons, and Keynote-safe vector charts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autofill-nextgen-slides-'))
    try {
      const bp: DeliverableBlueprint = {
        title: 'Pacific Coastal Eco-Tours Strategy',
        subtitle: 'ECON 320 — Tourism Economics',
        kind: 'presentation',
        slides: [
          {
            heading: 'Five questions guiding our launch plan',
            sectionLabel: 'ROADMAP',
            layout: 'roadmap',
            icon: 'compass',
            steps: [
              { stepTitle: 'Concept & market', detail: 'Mission, product mix, and monopolistic competition.' },
              { stepTitle: 'Tourism history', detail: 'Growth shocks from 2001 through the 2025 Green Fee.' },
              { stepTitle: 'Macro & wages', detail: 'Minimum wage rise to $16/hr and hiring cooldown.' },
              { stepTitle: 'Stimulus & FX', detail: '$2,000 check multiplier and strong-dollar tradeoffs.' }
            ],
            bullets: [],
            speakerNotes: 'Here is our quick roadmap across the four sections of the rubric.'
          },
          {
            heading: 'Four market structures compared side by side',
            sectionLabel: '1 · MARKET STRUCTURE',
            layout: 'comparison',
            icon: 'scale',
            steps: [
              { stepTitle: 'Perfect competition', detail: 'Identical goods and zero pricing power.' },
              { stepTitle: 'Monopolistic competition (Ours)', detail: 'Many tour firms, free entry, differentiated cultural brand.' },
              { stepTitle: 'Oligopoly', detail: 'Few dominant resort chains with high barriers.' },
              { stepTitle: 'Monopoly', detail: 'Single exclusive operator controlling the entire island.' }
            ],
            bullets: [],
            callout: 'Differentiation makes demand less elastic without blocking entry.',
            speakerNotes: 'Comparing the four Week 6 models shows why our venture fits monopolistic competition.'
          },
          {
            heading: 'How Hawaiʻi tourism adapted across four shocks',
            sectionLabel: '2 · TOURISM EVOLUTION',
            layout: 'timeline',
            icon: 'clock',
            steps: [
              { stepTitle: '2001–2004', detail: 'Mainland arrivals offset post-9/11 foreign drops (Bonham et al., 2006).' },
              { stepTitle: '2004–2006', detail: 'U.S.-flagged cruise ships home-ported locally (Pratt & Blake, 2009).' },
              { stepTitle: '2020', detail: 'COVID-19 cut state employment nearly 30 percent.' },
              { stepTitle: '2025', detail: 'Green Fee lifted TAT from 10.25% to 11% for climate resilience.' }
            ],
            bullets: [],
            speakerNotes: 'Tourism moved from pure arrival volume toward managed sustainable revenue.'
          },
          {
            heading: 'Sports events generate measurable net arrivals',
            sectionLabel: '2 · EVENT DEMAND',
            layout: 'chart-split',
            icon: 'chart',
            tableRows: [
              ['Event', 'Low estimate', 'High estimate'],
              ['Honolulu Marathon', '2183', '6519'],
              ['Pro Bowl', '5596', '6726'],
              ['Ironman Triathlon', '1880', '3583']
            ],
            bullets: [
              'Baumann et al. (2009) estimate net incremental visitor arrivals.',
              'Pro Bowl delivers the narrowest high-low range.'
            ],
            speakerNotes: 'This Keynote-safe vector chart compares net arrivals across three major sporting events.'
          },
          {
            heading: 'Wage floors rise while local hiring slows',
            sectionLabel: '3 · MACRO CONDITIONS',
            layout: 'metrics',
            icon: 'trend-up',
            metrics: [
              { value: '$16/hr', label: 'New minimum wage', detail: 'Effective Jan 1' },
              { value: '$18/hr', label: 'Scheduled 2028 floor', detail: 'State phase-in' },
              { value: '32,000', label: 'Affected workers', detail: 'Currently under $16/hr' }
            ],
            bullets: [
              'Entry payroll rises for check-in staff.',
              'Wage compression lifts lead guide pay.',
              'Slower hiring reduces turnover friction.',
              'Higher local pay supports kamaʻāina demand.'
            ],
            speakerNotes: 'Even with four bullets alongside three metric cards, every single bullet must appear cleanly.'
          },
          {
            heading: 'Overall verdict: a strong dollar mildly hurts',
            sectionLabel: '5 · VERDICT',
            layout: 'statement',
            icon: 'flag',
            callout: 'Local labor dominates our cost base while mainland guests can easily substitute cheaper foreign trips.',
            bullets: [
              'Imported gear savings remain small relative to payroll.',
              'Kamaʻāina pricing buffers weekday off-peak demand.'
            ],
            speakerNotes: 'Wrapping up, our net exposure to a stronger dollar is moderately negative.'
          }
        ],
        sections: [],
        citations: [
          'Baumann, Robert W., et al. (2009). Bowling in Hawaii. Journal of Sports Economics.',
          'Bonham, Carl S., et al. (2006). Impact of 9/11 on Tourism in Hawaii. Journal of Travel Research.'
        ],
        humanStepsRemaining: ['Record 10–15 minute presentation']
      }

      const syncSummary = writeDeliverableFiles(bp, 'ECON 320', undefined, { exactFolderPath: dir })
      const richSummary = await maybeAttachPdfDeliverable(bp, syncSummary, {
        course: 'ECON 320',
        themeId: 'coastal-ocean',
        allowNetworkMedia: false
      })
      const pptxPath = richSummary.files.find((f) => f.path.endsWith('.pptx'))?.path
      assert.ok(pptxPath, 'Expected .pptx file to be generated')

      const report = readDeliverableIntegrityReport(dir)
      assert.ok(report, 'Expected integrity report')
      const dropped = report.findings.filter((f) => f.bucket === 'D' && f.problem === 'dropped')
      assert.equal(
        dropped.length,
        0,
        `Expected 0 dropped items across all new layouts, got ${dropped.length}: ${JSON.stringify(dropped)}`
      )

      const buf = readFileSync(pptxPath)
      const zip = await JSZip.loadAsync(buf)
      const mediaPngs = Object.keys(zip.files).filter((n) => /^ppt\/media\/.+\.png$/i.test(n))
      assert.ok(mediaPngs.length >= 4, `Expected crisp embedded vector-to-PNG icons, found ${mediaPngs.length}`)

      // Verify Keynote-safe vector chart rendered cleanly onto slide XML (no fragile <c:chart>)
      const slideXmls = await Promise.all(
        Object.keys(zip.files)
          .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
          .map((n) => zip.files[n].async('string'))
      )
      const joinedXml = slideXmls.join('\n')
      assert.ok(joinedXml.includes('Honolulu Marathon') && joinedXml.includes('6,519'), 'Keynote-safe chart labels/values missing')

      const grade = gradePptxBuffer(buf)
      assert.ok(grade.visualCraftScore >= 82, `Expected executive Next-Gen visualCraftScore >= 82, got ${grade.visualCraftScore} (composite ${grade.compositeScore})`)
      assert.equal(grade.avgBorderedBoxesPerSlide, 0, `Borderless tonal surfaces should yield 0 heavy bordered boxes, got ${grade.avgBorderedBoxesPerSlide}`)
      assert.ok(grade.chartFiles >= 1, `Grader should detect Keynote-safe vector chart, got ${grade.chartFiles}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await test('multi-student visual differentiation produces distinct themes, covers, surfaces, and angles for the same assignment', async () => {
    assert.equal(Object.keys(DECK_THEMES).length, 10)
    const course = 'ECON-320-351'
    const title = 'Final Project Presentation'
    const students = [
      'student-alpha-101',
      'student-beta-202',
      'student-gamma-303',
      'student-delta-404',
      'student-epsilon-505',
      'student-zeta-606',
      'student-eta-707',
      'student-theta-808'
    ]
    const angles = students.map((sid) =>
      synthesizeStudentAngle({
        course,
        title,
        taskType: 'presentation',
        studentId: sid
      })
    )
    const distinctThemes = new Set(angles.map((a) => a.visualAestheticFamily))
    const distinctCovers = new Set(angles.map((a) => DECK_THEMES[a.visualAestheticFamily].coverStyle))
    const distinctSurfaces = new Set(angles.map((a) => DECK_THEMES[a.visualAestheticFamily].surfaceStyle))
    const distinctCaseGuidance = new Set(angles.map((a) => a.caseFocusGuidance))
    const distinctArcs = new Set(angles.map((a) => a.argumentArc))

    assert.ok(distinctThemes.size >= 3, `Expected >= 3 distinct deck themes across 5 students, got ${distinctThemes.size}`)
    assert.ok(distinctCovers.size >= 2, `Expected >= 2 distinct cover geometries, got ${distinctCovers.size}`)
    assert.ok(distinctSurfaces.size >= 2, `Expected >= 2 distinct surface styles, got ${distinctSurfaces.size}`)
    assert.ok(distinctCaseGuidance.size >= 3, `Expected >= 3 distinct caseFocusGuidance lenses, got ${distinctCaseGuidance.size}`)
    assert.ok(distinctArcs.size >= 3, `Expected >= 3 distinct argumentArc strategies, got ${distinctArcs.size}`)

    // Render the exact same minimal deck under two different students' themes and verify distinct visual palettes
    const pair = [angles[0], angles.find((a) => a.visualAestheticFamily !== angles[0].visualAestheticFamily)!]
    assert.ok(pair[1], 'Expected two students with distinct themes')
    const miniBp: DeliverableBlueprint = {
      title: 'Shared Assignment Test',
      subtitle: course,
      kind: 'presentation',
      slides: [
        {
          heading: 'Core mechanism analysis',
          sectionLabel: '1 · ANALYSIS',
          layout: 'bullets',
          bullets: ['First grounded point.', 'Second grounded point.'],
          speakerNotes: 'Natural spoken explanation.'
        }
      ],
      sections: [],
      citations: [],
      humanStepsRemaining: []
    }
    const deckA = await buildRichPptxBuffer(miniBp, { course, themeId: pair[0].visualAestheticFamily, fetchPhotos: false })
    const deckB = await buildRichPptxBuffer(miniBp, { course, themeId: pair[1].visualAestheticFamily, fetchPhotos: false })
    assert.notEqual(deckA.theme.id, deckB.theme.id)
    assert.notEqual(deckA.theme.accent, deckB.theme.accent)
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
