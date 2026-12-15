/**
 * Global Quality & Differentiation Tests (G1–G8):
 *  - Per-student angle & aesthetic differentiation (`student-angle.ts`)
 *  - Body-level course grounding & filler audit (`grounding-audit.ts`)
 *  - 1-click local past-paper import into My Voice (`voice-import.ts`)
 *  - Universal statistical quality grader & cross-student independence (`quality-grader.ts`)
 *  - Non-boxed editorial PPTX builder (0 bordered boxes/slide, 0 ALL-CAPS kickers, native charts)
 */
import assert from 'node:assert/strict'
import {
  formatStudentAngleBlock,
  synthesizeStudentAngle
} from '../../electron/services/autofill/portal/writing/student-angle'
import {
  buildBaselineHumanVoiceBlock,
  pickBaselineVoiceArchetype
} from '../../electron/services/autofill/portal/writing/baseline-voice'
import { auditBodyGrounding } from '../../electron/services/autofill/portal/writing/grounding-audit'
import { extractVoiceSamplesFromDocumentText } from '../../electron/services/autofill/portal/writing/voice-import'
import {
  gradePptxBuffer,
  gradeProseDeliverable,
  measureCrossStudentIndependence
} from '../../electron/services/autofill/quality/quality-grader'
import { buildRichPptxBuffer } from '../../electron/services/autofill/portal/deliver/pptx-builder'
import type { DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import type { WritingVoiceProfile } from '@copilot/shared'

async function run(): Promise<void> {
  // 1. G3 — Student A vs Student B get genuinely distinct angles & aesthetics on the SAME assignment
  const voiceA: WritingVoiceProfile = {
    strength: 'match',
    samples: [
      {
        id: 'a1',
        promptText: 'Sample',
        register: 'discussion',
        wordCount: 55,
        updatedAt: '2026-12-14',
        response:
          "I didn't agree with the chapter right away. Short point. When Honolulu delays building permits, rent spikes fast even if visitor counts flatten. Why don't local agencies publish permit timelines openly?"
      }
    ],
    metrics: {
      sampleCount: 1,
      totalWords: 55,
      avgSentenceLength: 11,
      sentenceLengthVariance: 6,
      contractionRate: 3.5,
      avgWordLength: 4.5,
      usesSemicolons: false,
      usesEmDashes: false,
      exclamationRate: 0,
      readingTone: 'Direct & Conversational',
      commonStarters: []
    },
    aiSummary: '',
    avoidWords: [],
    customNotes: ''
  }
  const voiceB: WritingVoiceProfile = {
    ...voiceA,
    samples: [
      {
        id: 'b1',
        promptText: 'Sample',
        register: 'analytical',
        wordCount: 65,
        updatedAt: '2026-12-14',
        response:
          'Empirical scholarship on island hospitality markets demonstrates that supply-side permitting constraints routinely amplify housing cost pressures during cyclical demand fluctuations; consequently, nominal wage expansion rarely translates into durable real purchasing power gains for entry-level service personnel.'
      }
    ]
  }
  const angleA = synthesizeStudentAngle({
    course: 'ECON 320',
    title: 'Final Project Presentation',
    taskType: 'presentation',
    voiceProfile: voiceA
  })
  const angleB = synthesizeStudentAngle({
    course: 'ECON 320',
    title: 'Final Project Presentation',
    taskType: 'presentation',
    voiceProfile: voiceB
  })
  assert.notEqual(angleA.seedId, angleB.seedId, 'distinct student profiles must produce distinct seeds')
  const blockA = formatStudentAngleBlock(angleA)
  assert.ok(blockA.includes('<student_angle') && blockA.includes('HEADLINES & SECTION TITLES'))
  console.log('✓ G3: Per-student angle synthesizer differentiates Student A vs Student B')

  // 2. G6 — Body-level course grounding audit separates grounded prose from generic filler
  const materials =
    'DBEDT 2024 Visitor Report: Hawaii welcomed 9.65 million visitors in 2023 spending $20.78 billion. Japanese arrivals recovered to 572,000 as the yen weakened to 152 JPY/USD. Lecture 9: Import leakage removes 42% of visitor dollars from island multipliers.'
  const groundedReport = auditBodyGrounding({
    bodyText:
      'DBEDT 2024 figures show Hawaii received 9.65 million visitors spending $20.78 billion, yet Japanese arrivals lagged at 572,000 under a 152 JPY/USD exchange rate while 42% import leakage trimmed local multipliers.',
    courseMaterials: materials,
    courseSources: [{ title: 'DBEDT 2024 Visitor Report' }]
  })
  const fillerReport = auditBodyGrounding({
    bodyText:
      'Throughout history, various stakeholders play a crucial role in modern society. Current research reveals significant gaps and many factors contribute to a holistic approach in tourism.',
    courseMaterials: materials,
    courseSources: [{ title: 'DBEDT 2024 Visitor Report' }]
  })
  assert.ok(groundedReport.score >= 75, `expected grounded score >= 75, got ${groundedReport.score}`)
  assert.ok(fillerReport.score < 50 && fillerReport.needsGroundingRepair, `expected filler score < 50, got ${fillerReport.score}`)
  console.log('✓ G6: Body-level course grounding audit cleanly flags generic filler vs course-grounded prose')

  // 3. G7 — Local past-paper voice import extracts body paragraphs & excludes References
  const mockPaper = [
    'Jane Doe\nECON 301\nOctober 2026',
    'Honolulu approved 1,420 multifamily permits in 2023, down 18% from its five-year trend. When mid-market builders wait nine months for utility sign-offs, carrying costs wipe out affordable units before construction even begins. I think city planners treat infrastructure and zoning as separate silos.',
    'Comparing Metcalf against regional cap-and-trade rules shows a clear contrast in price stability. A fixed carbon fee lets island utilities price battery storage over a ten-year horizon, whereas permit auctions swing wildly whenever fuel markets tighten. That difference matters for small grids.',
    'References',
    'Metcalf, G. E. (2019). Paying for Pollution. Oxford University Press. https://doi.org/10.1093/oso/example'
  ].join('\n\n')
  const imported = extractVoiceSamplesFromDocumentText(mockPaper, 'ECON301_Policy_Memo.docx', 'analytical')
  assert.equal(imported.length, 2, 'should import 2 body paragraphs and skip header + References')
  assert.ok(!imported.some((s) => s.response.includes('Oxford University Press')), 'References must not pollute voice samples')
  console.log('✓ G7: Local past-paper voice import skips headers/References and extracts body samples')

  // 4. G8 + G2 — Editorial non-boxed PPTX builder beats AI boxed-template baseline decisively
  const bp: DeliverableBlueprint = {
    title: 'Wao Kele Eco-Tours Under Macro Shocks',
    subtitle: 'Hawaii Tourism Economics',
    kind: 'presentation',
    slides: [
      {
        heading: 'TOURISM IDEA: Small cultural tours capture higher margins',
        kicker: 'SHOULD NOT RENDER AS ALL CAPS KICKER',
        bullets: [
          'Guided watershed hikes capped at 12 guests per tour',
          'Direct Windward farm sourcing cuts off-island leakage'
        ],
        callout: 'Local partnerships retain 68% of ticket revenue inside Oahu.',
        layout: 'statement',
        speakerNotes: 'Notes for slide 1.'
      },
      {
        heading: 'Visitor spending recovered faster than Japanese arrivals',
        bullets: [
          'Total arrivals hit 9.65M with $20.78B in visitor spend',
          'Japanese arrivals stayed 64% below 2019 at 152 JPY/USD'
        ],
        layout: 'chart-split',
        tableRows: [
          ['Year', 'Visitors (M)', 'Spend ($B)'],
          ['2019', '10.38', '17.75'],
          ['2022', '9.25', '19.29'],
          ['2023', '9.65', '20.78']
        ],
        speakerNotes: 'Notes for slide 2.'
      },
      {
        heading: 'How a $2,000 stimulus ripples through Oahu',
        bullets: ['Island import leakage removes roughly 42% each round'],
        layout: 'diagram',
        steps: [
          { stepTitle: 'Direct spend', detail: 'Guests book tours and hotel nights' },
          { stepTitle: 'Indirect orders', detail: 'Operators pay local farms and guides' },
          { stepTitle: 'Induced payroll', detail: 'Staff spend wages at Oahu shops' }
        ],
        speakerNotes: 'Notes for slide 3.'
      },
      {
        heading: 'Strong dollar cuts foreign arrivals unevenly',
        leftHeading: 'Revenue pressure',
        rightHeading: 'Cost cushion',
        bullets: ['Japanese and Canadian travelers face 25% higher costs'],
        rightColumn: ['Imported fuel and trail gear become cheaper'],
        layout: 'two-column',
        speakerNotes: 'Notes for slide 4.'
      }
    ],
    sections: [],
    citations: ['DBEDT. (2024). Annual Visitor Research Report.'],
    humanStepsRemaining: []
  }

  const built = await buildRichPptxBuffer(bp, {
    course: 'ECON-320-351',
    themeId: angleA.visualAestheticFamily,
    allowNetworkMedia: false
  })
  const score = gradePptxBuffer(built.buffer, {
    courseMaterials: materials,
    courseSources: [{ title: 'DBEDT 2024 Visitor Report' }]
  })
  assert.equal(score.avgBorderedBoxesPerSlide, 0, `expected 0 bordered AI boxes/slide, got ${score.avgBorderedBoxesPerSlide}`)
  assert.equal(score.allCapsKickerCount, 0, `expected 0 ALL-CAPS kickers, got ${score.allCapsKickerCount}`)
  assert.equal(score.colonHeadlinePct, 0, `expected redundant colon prefix stripped, got ${score.colonHeadlinePct}%`)
  assert.ok(score.slidesWithMediaOrChart >= 3, `should render vector icons + Keynote-safe chart across slides, got ${score.slidesWithMediaOrChart}`)
  assert.ok(score.antiSlopScore >= 85, `expected anti-slop >= 85, got ${score.antiSlopScore}`)
  console.log(
    `✓ G8 + G2: Editorial PPTX builder achieved 0 bordered boxes, 0 ALL-CAPS kickers, 0% colon headlines, Anti-Slop ${score.antiSlopScore}/100`
  )

  // 5. G2 — Cross-student independence & prose grading
  const ind = measureCrossStudentIndependence(
    { text: voiceA.samples[0].response, headings: ['Why Permits Drive Rent'], structureTags: ['verdict-first', 'econ-brief'] },
    { text: voiceB.samples[0].response, headings: ['Supply Constraints in Island Housing'], structureTags: ['deductive', 'minimal-case'] }
  )
  assert.ok(ind.independenceScore >= 85, `expected high cross-student independence, got ${ind.independenceScore}%`)
  const proseScore = gradeProseDeliverable({
    text: voiceA.samples[0].response,
    voiceSamples: [voiceA.samples[0].response]
  })
  assert.ok(proseScore.voiceFidelityScore >= 90)
  console.log(`✓ G2: Cross-student independence (${ind.independenceScore}%) & voice fidelity (${proseScore.voiceFidelityScore}/100) passed`)

  // 6. Zero-sample Day-1 baseline voice: consistent for one install, distinct across installs
  const arch1a = pickBaselineVoiceArchetype('install-seed-alpha')
  const arch1b = pickBaselineVoiceArchetype('install-seed-alpha')
  assert.equal(arch1a.id, arch1b.id, 'same install seed must keep one consistent baseline voice across all tasks')
  const baseBlock = buildBaselineHumanVoiceBlock({ register: 'discussion', seed: 'install-seed-alpha' })
  assert.ok(
    baseBlock.includes('<human_baseline_voice') &&
      baseBlock.includes('burstiness') &&
      baseBlock.includes('delve'),
    'zero-sample baseline block must enforce burstiness & banned clichés'
  )
  const zeroSampleAngleA = synthesizeStudentAngle({
    course: 'ECON 320',
    title: 'Discussion 4',
    taskType: 'discussion',
    voiceProfile: { ...voiceA, samples: [], baselineSeed: 'install-seed-alpha' }
  })
  const zeroSampleAngleB = synthesizeStudentAngle({
    course: 'ECON 320',
    title: 'Discussion 4',
    taskType: 'discussion',
    voiceProfile: { ...voiceA, samples: [], baselineSeed: 'install-seed-beta' }
  })
  assert.notEqual(zeroSampleAngleA.seedId, zeroSampleAngleB.seedId, 'distinct zero-sample installs must get distinct angles')
  console.log('✓ Day-1 zero-sample humanized baseline voice (consistent per install, distinct across installs) passed')

  console.log('\nALL GLOBAL QUALITY TESTS PASSED (6/6)')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})

