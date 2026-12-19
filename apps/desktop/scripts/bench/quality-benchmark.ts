/**
 * Universal Multi-Task Quality & Cross-Student Differentiation Benchmark CLI (`npm run bench:quality`).
 *
 * Scores:
 *   1. Real `.pptx` deck files (Before vs. After visual craft, media density, anti-slop, grounding)
 *   2. Multi-task writing & deck synthesis (student angle uniqueness, Student A vs. Student B
 *      cross-student independence, voice fidelity, grounding audit, prose craft)
 *
 * Usage:
 *   npm run bench:quality
 *   npm run bench:quality -- --pptx "/path/to/deck.pptx"
 */
import { existsSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import {
  gradePptxBuffer,
  gradeProseDeliverable,
  measureCrossStudentIndependence
} from '../../electron/services/autofill/quality/quality-grader'
import { buildRichPptxBuffer } from '../../electron/services/autofill/portal/deliver/pptx-builder'
import type { DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'

interface GoldenSetFile {
  studentProfiles: Array<{ id: string; label: string; samples: string[] }>
  cases: Array<{
    id: string
    taskType: 'discussion' | 'paper' | 'short-answer' | 'deck'
    course: string
    title: string
    instructions: string
    rubricKeywords: string[]
    courseSources: Array<{ title: string }>
    courseMaterials: string
  }>
}

function getArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null
}

async function run(): Promise<void> {
  const goldenPath = resolve(__dirname, '../../benchmarks/golden-set/cases.json')
  const golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as GoldenSetFile
  const deckCase = golden.cases.find((c) => c.taskType === 'deck')!

  const customPptx = getArgValue('--pptx')
  if (customPptx && existsSync(customPptx)) {
    const buf = readFileSync(customPptx)
    const score = gradePptxBuffer(buf, {
      courseMaterials: deckCase.courseMaterials,
      courseSources: deckCase.courseSources
    })
    console.log(`\n=== PPTX QUALITY SCORECARD: ${customPptx} ===`)
    console.log(JSON.stringify(score, null, 2))
    return
  }

  // Check if the real 7:23 PM baseline deck exists in ~/Documents/AutoFill Deliverables
  const realBaselinePath = join(
    process.env.HOME || '',
    'Documents',
    'AutoFill Deliverables',
    'ECON-320-351 - Final Project',
    'Economics of Tourism in Hawaii Final Project Presentation - Slides.pptx'
  )

  console.log('\n====================================================================')
  console.log(' AUTOFILL DESK — UNIVERSAL MULTI-TASK QUALITY BENCHMARK')
  console.log('====================================================================')

  if (existsSync(realBaselinePath)) {
    const beforeScore = gradePptxBuffer(readFileSync(realBaselinePath), {
      courseMaterials: deckCase.courseMaterials,
      courseSources: deckCase.courseSources
    })
    console.log('\n[Baseline Deck on Disk — ECON-320-351]')
    console.log(
      `  Composite: ${beforeScore.compositeScore}/100 | Visual Craft: ${beforeScore.visualCraftScore}/100 | Anti-Slop: ${beforeScore.antiSlopScore}/100 | Grounding: ${beforeScore.groundingScore}/100`
    )
    console.log(
      `  Media/Charts: ${beforeScore.visualMediaFiles} media, ${beforeScore.chartFiles} charts (${beforeScore.visualMediaDensityPct}% slides) | Bordered Boxes/Slide: ${beforeScore.avgBorderedBoxesPerSlide} | Colon Headlines: ${beforeScore.colonHeadlinePct}% | ALL-CAPS Kickers: ${beforeScore.allCapsKickerCount}`
    )
  }

  // Build upgraded sample deck from the frozen ECON-320-351 golden case to score the current builder
  const sampleBlueprint: DeliverableBlueprint = {
    title: 'Wao Kele Eco-Tours Under Macro Shocks',
    subtitle: 'ECON-320-351 · Hawaii Tourism Economics',
    kind: 'presentation',
    slides: [
      {
        heading: 'Small-group cultural tours capture higher margins',
        bullets: [
          'Guided Koʻolau watershed hikes limited to 12 guests per departure',
          'Direct partnerships with Windward farms cut import supply leakage',
          'Differentiated storytelling commands $165 ticket price vs. $85 bus tours'
        ],
        speakerNotes: 'Wao Kele Eco-Tours operates in monopolistic competition by combining watershed conservation with native Hawaiian storytelling.',
        layout: 'callout',
        callout: 'Local sourcing keeps 68% of ticket revenue inside Oahu rather than leaking to mainland franchises.'
      },
      {
        heading: 'Visitor spending recovered faster than Japanese arrivals',
        bullets: [
          'Total 2023 arrivals reached 9.65M with $20.78B in visitor spend',
          'Japanese arrivals stayed 64% below 2019 as the yen fell to 152 JPY/USD'
        ],
        speakerNotes: 'DBEDT 2024 data highlights the sharp divergence between domestic mainland spending and yen-constrained Japanese arrivals.',
        layout: 'table',
        tableRows: [
          ['Year', 'Visitors (M)', 'Spend ($B)', 'Japan (K)'],
          ['2019', '10.38', '17.75', '1580'],
          ['2022', '9.25', '19.29', '199'],
          ['2023', '9.65', '20.78', '572']
        ]
      },
      {
        heading: 'How a $2,000 stimulus ripples through Oahu',
        bullets: [
          'Island import leakage removes roughly 42% of each spending round'
        ],
        speakerNotes: 'Tracking direct, indirect, and induced rounds shows why local supplier ties raise the net regional multiplier.',
        layout: 'process',
        steps: [
          { stepTitle: 'Direct spend', detail: 'Guests book tours and hotel nights' },
          { stepTitle: 'Indirect orders', detail: 'Operators pay local farms and mechanics' },
          { stepTitle: 'Induced payroll', detail: 'Staff spend wages at Oahu shops' }
        ]
      },
      {
        heading: 'A strong dollar cuts international demand unevenly',
        bullets: [
          'Japanese and Canadian visitors face 25–35% higher trip costs',
          'U.S. mainland families substitute Europe or Japan over Waikiki'
        ],
        rightColumn: [
          'Lower imported fuel and trail-gear costs cushion operating expenses',
          'Domestic cultural travelers stay more resilient than package groups'
        ],
        leftHeading: 'Revenue headwinds',
        rightHeading: 'Cost offsets',
        speakerNotes: 'Lecture 9 shows exchange-rate appreciation hurts inbound foreign demand more than it saves on imported inputs.',
        layout: 'two-column'
      }
    ],
    sections: [],
    citations: [
      'DBEDT. (2024). Annual Visitor Research Report.',
      'UHERO. (2024). Hawaii Macroeconomic Forecast.'
    ],
    humanStepsRemaining: []
  }

  const built = await buildRichPptxBuffer(sampleBlueprint, {
    course: deckCase.course
  })
  const deckScore = gradePptxBuffer(built.buffer, {
    courseMaterials: deckCase.courseMaterials,
    courseSources: deckCase.courseSources
  })
  console.log(`\n[Current Builder Output — Theme: ${built.theme.name}]`)
  console.log(
    `  Composite: ${deckScore.compositeScore}/100 | Visual Craft: ${deckScore.visualCraftScore}/100 | Anti-Slop: ${deckScore.antiSlopScore}/100 | Grounding: ${deckScore.groundingScore}/100`
  )
  console.log(
    `  Media/Charts: ${deckScore.visualMediaFiles} media, ${deckScore.chartFiles} charts (${deckScore.visualMediaDensityPct}% slides) | Bordered Boxes/Slide: ${deckScore.avgBorderedBoxesPerSlide} | Colon Headlines: ${deckScore.colonHeadlinePct}% | ALL-CAPS Kickers: ${deckScore.allCapsKickerCount}`
  )

  // Score Student A vs Student B prose independence on the Discussion golden case
  const discCase = golden.cases.find((c) => c.id === 'bench-discussion-econ')!
  const [studentA, studentB] = golden.studentProfiles
  const draftA =
    "A $2,000 boost in visitor spending helps Oahu tour operators at first, yet it doesn't automatically leave service workers better off. Here's why. In Week 6's multiplier model, direct hotel and tour spending creates indirect supplier orders and induced local payroll, but island import leakage pulls roughly 42% of those dollars straight off-island for imported food and fuel. Meanwhile, UHERO's 2024 brief shows nominal service wages grew 11% while two-bedroom rents jumped 22% because housing supply is inelastic with only 1,420 multifamily permits approved in 2023. My verdict is straightforward: extra visitor spending strains workers unless Honolulu relaxes permitting bottlenecks so wage gains aren't swallowed by rent."
  const draftB =
    'Evaluating whether an incremental $2,000 injection of visitor expenditure benefits Hawaii service workers requires weighing multiplier gains against local supply constraints. Although the direct, indirect, and induced rounds outlined in Week 6 expand aggregate labor demand, approximately 42% import leakage substantially attenuates domestic retention. Concurrently, UHERO (2024) documents an 11% increase in nominal service wages paired with a 22% rise in median two-bedroom rents under highly inelastic housing supply (1,420 multifamily permits in 2023). Consequently, the net verdict is negative for real worker purchasing power unless tourism growth is accompanied by policies expanding urban residential elasticity.'

  const scoreA = gradeProseDeliverable({
    text: draftA,
    courseMaterials: discCase.courseMaterials,
    courseSources: discCase.courseSources,
    voiceSamples: studentA.samples,
    rubricKeywords: discCase.rubricKeywords
  })
  const scoreB = gradeProseDeliverable({
    text: draftB,
    courseMaterials: discCase.courseMaterials,
    courseSources: discCase.courseSources,
    voiceSamples: studentB.samples,
    rubricKeywords: discCase.rubricKeywords
  })
  const ind = measureCrossStudentIndependence(
    { text: draftA, headings: ['Why Visitor Dollars Leak'], structureTags: ['conversational', 'verdict-first'] },
    { text: draftB, headings: ['Multiplier Gains vs Supply Limits'], structureTags: ['analytical', 'thesis-deductive'] }
  )

  console.log('\n[Multi-Student Prose & Voice Calibration Check — Discussion]')
  console.log(
    `  Student A (${studentA.label}): Composite ${scoreA.compositeScore}/100 (Ground ${scoreA.groundingScore} · Craft ${scoreA.antiSlopScore} · Voice ${scoreA.voiceFidelityScore} · Rubric ${scoreA.rubricCoverageScore})`
  )
  console.log(
    `  Student B (${studentB.label}): Composite ${scoreB.compositeScore}/100 (Ground ${scoreB.groundingScore} · Craft ${scoreB.antiSlopScore} · Voice ${scoreB.voiceFidelityScore} · Rubric ${scoreB.rubricCoverageScore})`
  )
  console.log(
    `  Cross-Student Independence: ${ind.independenceScore}% (Lexical ${ind.lexicalDivergencePct}% · Headlines ${ind.headlineDivergencePct}% · Structure ${ind.structuralDivergencePct}%)`
  )
  console.log('====================================================================\n')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
