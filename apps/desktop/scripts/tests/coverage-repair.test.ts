/**
 * Multi-part requirements and the automatic coverage repair (benchmark D1, 2026-12-10).
 *
 * The app's deck answered "positive and negative effects of a strong dollar" with negatives plus
 * "mitigations"; the word-match rule saw the topic words and marked it covered, and nothing would
 * have repaired it anyway. Synthetic data in OTHER domains (remote work, a city policy) so the rule
 * is proven generic. Zero network/API calls.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  asksForVerdict,
  checkCoverageDeterministic,
  requirementParts,
  type CoverageSummary,
  type SpecRequirement
} from '../../electron/services/autofill/portal/deliver/spec-coverage'
import {
  MAX_REPAIRABLE_GAPS,
  buildCoverageRepairInstruction,
  findEmptySections,
  repairCoverageGaps,
  snapshotDeliverableFolder
} from '../../electron/services/autofill/portal/deliver/coverage-repair'
import type { TestSuite } from './suites'

const notes = (t: string): string =>
  `Here I talk through ${t}, tying it to what our team actually saw over the last two quarters and why it matters for planning next year.`

function deck(slides: Array<{ heading: string; bullets: string[] }>): DeliverableBlueprint {
  return {
    title: 'Remote Work at Harbor Analytics',
    subtitle: 'Final project',
    kind: 'slides',
    slides: slides.map((s) => ({ ...s, speakerNotes: notes(s.heading), layout: 'bullets' })),
    sections: [],
    citations: [],
    humanStepsRemaining: []
  } as unknown as DeliverableBlueprint
}

const REQS: SpecRequirement[] = [
  { id: 'R1', text: 'Explain the positive and negative effects of remote work on your team.', kind: 'content' },
  { id: 'R2', text: 'Provide an overall assessment of whether remote work is more beneficial or harmful for your team.', kind: 'content' },
  { id: 'R3', text: 'Describe the direct, indirect, and induced effects of the new city transit subsidy on your team.', kind: 'content' },
  { id: 'R4', text: 'Describe the office location and the team members.', kind: 'content' }
]

export const suite: TestSuite = {
  name: 'Coverage repair (multi-part requirements need every part; one revision, kept only if better)',
  run: async (ctx) => {
    ctx.step?.('requirementParts / asksForVerdict')
    assert.deepEqual(requirementParts(REQS[0].text).sort(), ['negati', 'positi'])
    assert.deepEqual(requirementParts(REQS[2].text).sort(), ['direct', 'indire', 'induce'])
    assert.deepEqual(requirementParts('List the advantages and disadvantages of each option').sort(), ['advant', 'disadv'])
    assert.deepEqual(requirementParts('Weigh the benefits and risks of the merger').sort(), ['benefi', 'risk'])
    assert.deepEqual(requirementParts(REQS[3].text), [], 'plain "X and Y" lists are not contrast parts')
    assert.deepEqual(requirementParts('Explain supply and demand in the market'), [])
    assert.ok(asksForVerdict(REQS[1].text))
    assert.ok(asksForVerdict('Decide whether the city should adopt plan A or plan B'))
    assert.ok(!asksForVerdict('Recommend a revenue recycling design such as dividends'), 'a named recommendation is word-checkable')
    assert.ok(!asksForVerdict(REQS[3].text))

    ctx.step?.('word-match rule no longer passes a one-sided answer')
    // The D1 shape: downsides plus "mitigations", no upside, no verdict
    const oneSided = deck([
      {
        heading: 'Remote work: effects on our team',
        bullets: [
          'Negative: fewer hallway conversations slow onboarding of new team members',
          'Negative: time-zone spread delays code review',
          'Mitigation: weekly in-person day at the office location keeps the team connected',
          'Our remote work setup is less vulnerable than fully distributed teams'
        ]
      },
      { heading: 'Transit subsidy effects', bullets: ['Direct effect: cheaper commutes for the team', 'Indirect effect: suppliers near stations gain', 'Induced effect: staff spend the savings locally'] },
      { heading: 'Our office and team', bullets: ['Office location: downtown, two blocks from the station', 'Team members: six analysts and two engineers'] }
    ])
    const rules = new Map(checkCoverageDeterministic(REQS, oneSided).map((d) => [d.req.id, d.status]))
    assert.equal(rules.get('R1'), 'uncertain', 'one-sided answer goes to the judge, never auto-covered')
    assert.notEqual(rules.get('R2'), 'covered', 'a verdict is never confirmed by word overlap')
    assert.equal(rules.get('R3'), 'covered', 'all three listed kinds present → covered')
    assert.equal(rules.get('R4'), 'covered')

    const balanced = deck([
      {
        heading: 'Remote work: positive and negative effects',
        bullets: ['Positive: hiring from a wider pool of team members', 'Positive: no commute time', 'Negative: slower onboarding', 'Negative: delayed code review']
      }
    ])
    assert.equal(new Map(checkCoverageDeterministic(REQS.slice(0, 1), balanced).map((d) => [d.req.id, d.status])).get('R1'), 'covered')

    ctx.step?.('empty labelled parts (benchmark D2)')
    const withEmpty = {
      slides: [
        // D2 shape: left heading, no left items, right column filled
        { heading: 'Harm Profile', leftHeading: 'Identified harms & who is harmed', rightHeading: 'Rationales', bullets: [], rightColumn: ['Budget limits', 'Efficiency claims'] },
        { heading: 'Verdict', calloutHeading: 'Final decision', callout: '', bullets: ['Point'] },
        { heading: 'Risks', tableRows: [['Risk', 'Who', 'Fix']], bullets: [] },
        // Fine: right list empty → renderer splits the left items across both columns
        { heading: 'Split', leftHeading: 'A', rightHeading: 'B', bullets: ['1', '2', '3', '4'] },
        { heading: 'Full', leftHeading: 'A', rightHeading: 'B', bullets: ['1'], rightColumn: ['2'], calloutHeading: 'C', callout: 'text', tableRows: [['h'], ['r']] }
      ]
    }
    const empties = findEmptySections(withEmpty)
    assert.equal(empties.length, 3, JSON.stringify(empties))
    assert.match(empties[0], /^Slide 2 "Harm Profile": the "Identified harms & who is harmed" part has a heading but no content/)
    assert.match(empties[1], /"Final decision" part/)
    assert.match(empties[2], /header row but no rows/)
    const emptyInstr = buildCoverageRepairInstruction([], 'slides', empties)
    assert.ok(!/fully answers these requirements/.test(emptyInstr), 'no requirement section when none are missing')
    assert.match(emptyInstr, /labelled parts are empty/)
    assert.match(emptyInstr, /Identified harms & who is harmed/)

    ctx.step?.('repair instruction')
    const instr = buildCoverageRepairInstruction(['Explain the positive and negative effects of remote work (partly)'], 'slides')
    assert.match(instr, /deck/)
    assert.match(instr, /EVERY part/)
    assert.match(instr, /positive and negative effects of remote work/)
    assert.match(instr, /Keep everything else/)

    ctx.step?.('repair loop: keep when better, restore otherwise')
    const dir = mkdtempSync(join(tmpdir(), 'cov-repair-'))
    try {
      const deckFile = join(dir, 'Deck - Slides.pptx')
      const bpFile = join(dir, '.blueprint.json')
      const write = (tag: string) => {
        writeFileSync(deckFile, `pptx-${tag}`)
        writeFileSync(bpFile, `{"v":"${tag}"}`)
      }
      write('first')
      const first: CoverageSummary = { covered: 11, total: 13, missing: ['A (partly)', 'B'] }
      type S = { tag: string }

      // Kept: the revision covers more
      let refineCalls = 0
      const kept = await repairCoverageGaps<S>({
        summary: { tag: 'first' },
        coverage: first,
        kind: 'slides',
        refine: async (instruction) => {
          refineCalls++
          assert.match(instruction, /- A \(partly\)\n- B/)
          write('second')
          return { tag: 'second' }
        },
        check: async () => ({ covered: 13, total: 13, missing: [] }),
        restore: snapshotDeliverableFolder(dir)
      })
      assert.equal(refineCalls, 1)
      assert.equal(kept.repaired, true)
      assert.equal(kept.summary.tag, 'second')
      assert.equal(readFileSync(deckFile, 'utf8'), 'pptx-second')

      // Not better: originals restored byte-exact, files the revision added removed
      write('first')
      const notBetter = await repairCoverageGaps<S>({
        summary: { tag: 'first' },
        coverage: first,
        kind: 'slides',
        refine: async () => {
          write('worse')
          writeFileSync(join(dir, 'extra.md'), 'added by revision')
          return { tag: 'worse' }
        },
        check: async () => ({ covered: 11, total: 13, missing: ['A', 'C'] }),
        restore: snapshotDeliverableFolder(dir)
      })
      assert.equal(notBetter.repaired, false)
      assert.equal(notBetter.summary.tag, 'first')
      assert.deepEqual(notBetter.coverage, first)
      assert.equal(readFileSync(deckFile, 'utf8'), 'pptx-first')
      assert.equal(readFileSync(bpFile, 'utf8'), '{"v":"first"}')
      assert.ok(!existsSync(join(dir, 'extra.md')))

      // Revision throws: originals restored, first draft returned
      const failed = await repairCoverageGaps<S>({
        summary: { tag: 'first' },
        coverage: first,
        kind: 'slides',
        refine: async () => {
          write('half-written')
          throw new Error('model overloaded')
        },
        check: async () => {
          throw new Error('check must not run')
        },
        restore: snapshotDeliverableFolder(dir)
      })
      assert.equal(failed.repaired, false)
      assert.equal(readFileSync(deckFile, 'utf8'), 'pptx-first')

      // Empty parts only (coverage full): kept when the parts get filled at equal coverage…
      write('first')
      const full: CoverageSummary = { covered: 10, total: 10, missing: [] }
      const filledParts = await repairCoverageGaps<S>({
        summary: { tag: 'first' },
        coverage: full,
        kind: 'slides',
        emptySections: ['Slide 6 "Harm Profile": the "Harms" part has a heading but no content'],
        countEmpty: (s) => (s.tag === 'filled' ? 0 : 1),
        refine: async (instruction) => {
          assert.match(instruction, /labelled parts are empty/)
          write('filled')
          return { tag: 'filled' }
        },
        check: async () => ({ covered: 10, total: 10, missing: [] }),
        restore: snapshotDeliverableFolder(dir)
      })
      assert.equal(filledParts.repaired, true)
      assert.equal(readFileSync(deckFile, 'utf8'), 'pptx-filled')
      // …and restored when filling them cost a requirement
      write('first')
      const costly = await repairCoverageGaps<S>({
        summary: { tag: 'first' },
        coverage: full,
        kind: 'slides',
        emptySections: ['x'],
        countEmpty: () => 0,
        refine: async () => {
          write('lost-one')
          return { tag: 'lost-one' }
        },
        check: async () => ({ covered: 9, total: 10, missing: ['R3'] }),
        restore: snapshotDeliverableFolder(dir)
      })
      assert.equal(costly.repaired, false)
      assert.equal(readFileSync(deckFile, 'utf8'), 'pptx-first')

      // Nothing missing / too many gaps: no revision at all
      for (const coverage of [
        { covered: 13, total: 13, missing: [] },
        { covered: 2, total: 13, missing: Array.from({ length: MAX_REPAIRABLE_GAPS + 1 }, (_, i) => `R${i}`) }
      ]) {
        const r = await repairCoverageGaps<S>({
          summary: { tag: 'first' },
          coverage,
          kind: 'slides',
          refine: async () => {
            throw new Error('refine must not run')
          },
          check: async () => null,
          restore: async () => undefined
        })
        assert.equal(r.repaired, false)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
