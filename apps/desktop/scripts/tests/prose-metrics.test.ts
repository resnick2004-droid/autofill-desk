/**
 * Regression suite for the 6-metric statistical prose quality analyzer (`portal/writing/prose-metrics.ts`)
 * powered by `compromise` + `text-readability` + bidirectional MTLD, plus `quality-grader.ts` integration
 * and the `shouldKeepMetricPolish` rollback guard.
 *
 * Zero network, zero LLM calls.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeProseMetrics,
  buildMetricPolishInstruction,
  computeMTLD,
  shouldKeepMetricPolish
} from '../../electron/services/autofill/portal/writing/prose-metrics'
import { polishDiscussionBodyIfNeeded } from '../../electron/services/autofill/portal/writing/draft-refine'
import { inferOutlineItemKind } from '../../electron/services/autofill/portal/course/outline-source'
import { migrateLegacyUserDataIfNeeded } from '../../electron/services/autofill/storage/userdata-migration'
import { gradeProseDeliverable } from '../../electron/services/autofill/quality/quality-grader'
import type { SuiteContext, TestSuite } from './suites'

const STIFF_AI_SAMPLE = `
In today's rapidly evolving landscape, sustainable tourism serves as a vital catalyst for economic resilience. Furthermore, it is important to note that local communities play a crucial role in fostering environmental stewardship. Moreover, tourism operators must delve into multifaceted strategies to navigate emerging challenges. Consequently, businesses that prioritize sustainability ultimately pave the way for long-term prosperity. Additionally, policymakers play a pivotal role in establishing frameworks that underscore ecological preservation. Notably, rising labor costs present a significant challenge for hospitality enterprises across the region. Furthermore, shifting consumer preferences require organizations to adopt innovative approaches to remain competitive. Crucially, balancing economic growth with environmental protection remains a complex endeavor. In conclusion, sustainable tourism represents a testament to the enduring importance of strategic planning in today's modern world.
`

const NATURAL_PAPER_SAMPLE = `
Hawaii's tourism economy sits on an awkward fault line. On one hand, visitor spending supports roughly a fifth of state output; on the other, outside shocks hit arrivals hard and fast. Bonham et al. (2006) showed something counterintuitive after 9/11: while international visitors fell sharply, domestic travelers from the U.S. mainland actually grew enough to keep Hawaii's hotels busy. People skipped overseas flights and picked a destination that felt tropical without needing a passport.

Two decades later, the pressures look different. Total state employment has barely moved since mid-2024, and Indeed job postings sit well below their 2022 peak. At the same time, Hawaii's minimum wage climbs to $16 an hour on January 1 and $18 by 2028, directly affecting roughly 32,000 workers. For a small tour company on Oahu, that creates a squeeze on both ends. Payroll rises for check-in staff and guides, yet mainland families worried about a national downturn can easily skip a $95 boat trip and snorkel from the beach for free.

That does not mean small operators are helpless. Pratt and Blake (2009) noted that when U.S.-flagged cruise ships home-ported in Hawaii in 2004, local tax and crew spending stayed inside the state economy. Local tour operators can borrow the same logic on a smaller scale: cap group sizes at 10, offer discounted kamaaina rates on slow Tuesdays, and lean on cultural storytelling that generic Waikiki catamarans cannot copy.
`

const NATURAL_SCRIPT_SAMPLE = `
Hi everyone. My business is Ko'olau Reef and Canoe Tours, based at He'eia Kea Small Boat Harbor on Windward Oahu.

Why Kaneohe Bay? Simple: it's sheltered, away from crowded Waikiki, and tied to a real cultural story. Our guides paddle small groups out to the sandbar, point out the traditional Hawaiian fishponds along the shore, and only allow reef-safe sunscreen at the snorkel stop.

Our main market is mainland U.S. families and couples. Bonham and colleagues found that after 9/11, mainland arrivals grew enough to offset international declines, so domestic visitors have been Hawaii's steadiest base. On slow weekdays, we also offer kamaaina rates for locals. In Week 6 terms, that's price discrimination across two groups with different elasticities.
`

export const suite: TestSuite = {
  name: 'prose-metrics',
  async run(ctx: SuiteContext): Promise<void> {
    ctx.step?.('bidirectional MTLD lexical diversity')
    const repetitive = 'The market is good. The market is strong. The market is good and the market is strong. '.repeat(8)
    const lowMtld = computeMTLD(repetitive)
    const highMtld = computeMTLD(NATURAL_PAPER_SAMPLE)
    assert.ok(lowMtld < 30, `Expected low MTLD on repetitive text, got ${lowMtld}`)
    assert.ok(highMtld > 80, `Expected high MTLD on rich college prose, got ${highMtld}`)

    ctx.step?.('6-signal differentiation: stiff AI essay vs natural college paper')
    const stiffReport = analyzeProseMetrics(STIFF_AI_SAMPLE, 'paper')
    const naturalReport = analyzeProseMetrics(NATURAL_PAPER_SAMPLE, 'paper', {
      courseTerms: ['Bonham', 'Pratt', 'minimum wage', 'kamaaina']
    })
    assert.equal(stiffReport.passing, false, 'Stiff AI sample must fail objective prose benchmarks')
    assert.ok(stiffReport.burstiness < 0.28, `Expected flat burstiness < 0.28, got ${stiffReport.burstiness}`)
    assert.ok(stiffReport.discourseMarkerPer1k > 25, `Expected high signpost density, got ${stiffReport.discourseMarkerPer1k}`)
    assert.ok(stiffReport.overallScore < 60, `Expected stiff score < 60, got ${stiffReport.overallScore}`)
    assert.ok(stiffReport.failingFindings.length >= 3, 'Expected actionable failing findings')

    assert.equal(naturalReport.passing, true, `Natural college paper should pass, failed: ${naturalReport.failingFindings.join('; ')}`)
    assert.ok(naturalReport.burstiness >= 0.38, `Expected natural burstiness >= 0.38, got ${naturalReport.burstiness}`)
    assert.ok(naturalReport.openerEntropyBits >= 2.5, `Expected varied syntactic openers, got ${naturalReport.openerEntropyBits}`)
    assert.equal(naturalReport.discourseMarkerPer1k, 0)
    assert.ok(naturalReport.specificityPer100 >= 8, `Expected strong entity/number specificity, got ${naturalReport.specificityPer100}`)
    assert.ok(naturalReport.overallScore >= 88, `Expected natural paper score >= 88, got ${naturalReport.overallScore}`)

    ctx.step?.('genre calibration: spoken script readability band')
    const scriptReport = analyzeProseMetrics(NATURAL_SCRIPT_SAMPLE, 'script')
    assert.equal(scriptReport.passing, true, `Natural spoken script should pass, got: ${scriptReport.failingFindings.join('; ')}`)
    assert.ok(scriptReport.fleschKincaidGrade <= 11.2, `Spoken script should stay crisp (<=11.2), got ${scriptReport.fleschKincaidGrade}`)

    ctx.step?.('zero-token skip & surgical polish directive + rollback guard')
    assert.equal(buildMetricPolishInstruction(naturalReport), '', 'Passing draft must produce empty polish directive (0 extra tokens)')
    const directive = buildMetricPolishInstruction(stiffReport)
    assert.ok(directive.includes('burstiness') || directive.includes('signpost'), 'Failing draft must produce specific numeric polish guidance')
    assert.equal(shouldKeepMetricPolish(stiffReport, naturalReport), true, 'Rollback guard must accept genuine improvement')
    assert.equal(shouldKeepMetricPolish(naturalReport, stiffReport), false, 'Rollback guard must reject statistical regression')

    ctx.step?.('quality-grader integration')
    const graded = gradeProseDeliverable({
      text: NATURAL_PAPER_SAMPLE,
      genre: 'paper',
      courseMaterials: 'Bonham et al. (2006) Hawaii tourism Pratt and Blake (2009) minimum wage $16',
      rubricKeywords: ['Bonham', 'minimum wage', 'Pratt']
    })
    assert.ok(graded.mtld > 80)
    assert.ok(graded.openerEntropyBits >= 2.5)
    assert.ok(graded.statisticalCraftScore >= 88)
    assert.ok(graded.compositeScore >= 85)

    ctx.step?.('discussion metric polish skips passing draft with 0 calls')
    const discRes = await polishDiscussionBodyIfNeeded({
      body: NATURAL_PAPER_SAMPLE,
      apiKey: 'fake-key-must-not-be-called',
      promptContext: 'Discussion Week 6',
      signal: new AbortController().signal
    })
    assert.equal(discRes.polished, false)
    assert.equal(discRes.body, NATURAL_PAPER_SAMPLE)

    ctx.step?.('B6 generic outline item kind classification')
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/d2l/lms/quizzing/user/quiz_summary.d2l?qi=5', true), {
      kind: 'quiz',
      readable: false
    })
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/courses/10/external_tools/3', true), {
      kind: 'tool',
      readable: false
    })
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/d2l/lms/checklist/view.d2l', true), {
      kind: 'tool',
      readable: false
    })
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/courses/10/discussion_topics/4', true), {
      kind: 'discussion',
      readable: true
    })
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/courses/10/assignments/9', true), {
      kind: 'assignment',
      readable: true
    })
    assert.deepEqual(inferOutlineItemKind('https://lms.edu/content/enforced/10/Week6.pdf', true), {
      kind: 'file',
      readable: true
    })
    assert.deepEqual(inferOutlineItemKind('https://docs.google.com/document/d/xyz', false), {
      kind: 'link',
      readable: false
    })

    ctx.step?.('C11 non-destructive userData migration to AutoFill Desk')
    const baseTmp = mkdtempSync(join(tmpdir(), 'af-migrate-'))
    try {
      const legacyDir = join(baseTmp, 'HUD Copilot')
      const targetDir = join(baseTmp, 'AutoFill Desk')
      mkdirSync(legacyDir, { recursive: true })
      writeFileSync(join(legacyDir, 'config.json'), JSON.stringify({ portalHomeUrl: 'https://lamaku.hawaii.edu' }))
      writeFileSync(join(legacyDir, 'course-map.json'), JSON.stringify({ version: 1, courses: [] }))

      const first = migrateLegacyUserDataIfNeeded(targetDir)
      assert.equal(first.migrated, true)
      assert.ok(first.copiedFiles.includes('config.json'))
      assert.ok(first.copiedFiles.includes('course-map.json'))
      assert.equal(existsSync(join(legacyDir, 'config.json')), true, 'Legacy folder must remain untouched')
      assert.ok(readFileSync(join(targetDir, 'config.json'), 'utf8').includes('lamaku.hawaii.edu'))

      // Second run must be a no-op
      const second = migrateLegacyUserDataIfNeeded(targetDir)
      assert.equal(second.migrated, false)
    } finally {
      rmSync(baseTmp, { recursive: true, force: true })
    }
  }
}

