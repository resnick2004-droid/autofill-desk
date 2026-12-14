/**
 * Wave 3 unit tests — Citation-JS CSL engine + Crossref/Semantic Scholar,
 * My Voice local stylometry, write-good prose linter, and discipline genre blueprints.
 */
import assert from 'node:assert/strict'
import {
  detectRequestedCitationStyle,
  formatBibliography,
  formatCitationEntry,
  formatInTextCitation,
  resolveCiteTags,
  searchSemanticScholar,
  verifyDoiViaCrossref,
  type CitationSource
} from '../../electron/services/autofill/portal/writing/citation-engine'
import {
  computeStylometricFingerprint,
  formatStylometricDirective
} from '../../electron/services/autofill/portal/writing/stylometry'
import { lintAcademicProse } from '../../electron/services/autofill/portal/writing/prose-linter'
import {
  formatGenreBlueprintBlock,
  selectGenreBlueprint
} from '../../electron/services/autofill/portal/writing/genre-blueprints'

async function run(): Promise<void> {
  // 1. T7 — Deterministic CSL citations across APA, MLA, Chicago, IEEE + [cite:N] resolution
  const sources: CitationSource[] = [
    {
      id: 'smith23',
      title: 'Urban Housing Affordability and Transit Corridors',
      authors: ['Jane Smith', 'Carlos Rivera'],
      year: '2023',
      venue: 'Journal of Urban Economics',
      volume: '134',
      pages: '101-124',
      doi: '10.1016/j.jue.2023.103500'
    },
    {
      id: 'patel21',
      title: 'Empirical Models of Local Tax Incidence',
      authors: ['Asha Patel'],
      year: '2021',
      venue: 'National Tax Journal',
      url: 'https://example.org/patel21'
    }
  ]

  assert.equal(detectRequestedCitationStyle('Format your Works Cited page in MLA 9 style.'), 'mla')
  assert.equal(detectRequestedCitationStyle('Use IEEE numbered citations for engineering.'), 'ieee')
  assert.equal(detectRequestedCitationStyle('Standard academic paper'), 'apa')

  const apa = formatCitationEntry(sources[0], 'apa')
  assert.ok(apa.includes('Smith') && apa.includes('2023') && apa.includes('10.1016/j.jue.2023.103500'), `unexpected APA: ${apa}`)
  const mla = formatCitationEntry(sources[0], 'mla')
  assert.ok(mla.includes('Smith, Jane') && mla.includes('vol. 134') && mla.includes('pp. 101-124'), `unexpected MLA: ${mla}`)
  const ieee = formatCitationEntry(sources[0], 'ieee', 1)
  assert.ok(ieee.startsWith('[1]') && ieee.includes('J. Smith and C. Rivera'), `unexpected IEEE: ${ieee}`)
  const chicago = formatCitationEntry(sources[0], 'chicago')
  assert.ok(chicago.includes('2023.') && chicago.includes('Journal of Urban Economics'), `unexpected Chicago: ${chicago}`)

  assert.equal(formatInTextCitation(sources[0], 'apa'), '(Smith & Rivera, 2023)')
  assert.equal(formatInTextCitation(sources[0], 'mla'), '(Smith and Rivera)')
  assert.equal(formatInTextCitation(sources[0], 'ieee', 1), '[1]')

  const bib = formatBibliography([sources[0], sources[0], sources[1]], 'apa')
  assert.equal(bib.length, 2, 'duplicate DOI entries should dedupe cleanly')

  const resolved = resolveCiteTags(
    'Transit access lowers rent variance [cite:1], while tax incidence shifts onto land [cite:patel21].',
    sources,
    'apa'
  )
  assert.ok(resolved.text.includes('(Smith & Rivera, 2023)') && resolved.text.includes('(Patel, 2021)'))
  assert.deepEqual(resolved.citedIndices, [1, 2])
  console.log('✓ T7a: Citation-JS APA/MLA/Chicago/IEEE formatting & [cite:N] resolver passed')

  // 2. T7b — Keyless Crossref DOI verifier & Semantic Scholar lookup (mocked fetcher)
  const crossref = await verifyDoiViaCrossref('https://doi.org/10.1016/j.jue.2023.103500', async () => ({
    message: {
      title: ['Urban Housing Affordability'],
      author: [{ given: 'Jane', family: 'Smith' }],
      issued: { 'date-parts': [[2023]] },
      'container-title': ['Journal of Urban Economics'],
      volume: '134',
      page: '101-124'
    }
  }))
  assert.ok(crossref && crossref.title === 'Urban Housing Affordability' && crossref.authors[0] === 'Jane Smith')

  const s2 = await searchSemanticScholar('minimum wage hospitality', {
    fetchJson: async () => ({
      data: [
        {
          paperId: 'abc123',
          title: 'Hospitality Labor Markets After Wage Floors',
          year: 2022,
          venue: 'ILR Review',
          authors: [{ name: 'Elena Gomez' }],
          externalIds: { DOI: '10.1177/00197939220001' }
        }
      ]
    })
  })
  assert.equal(s2.length, 1)
  assert.equal(s2[0].doi, '10.1177/00197939220001')
  console.log('✓ T7b: Crossref DOI verification & Semantic Scholar search passed')

  // 3. T8 — Local stylometric fingerprinting over raw student writing samples
  const humanSamples = [
    `I didn't buy the textbook's first assumption right away. When you look at Honolulu's rent numbers from 2019 through 2024, supply limits explain far more than short-term tourism swings (especially in outer neighborhoods like Kapolei). Still, zoning reform alone won't solve construction labor bottlenecks overnight. Why do cities keep treating permits and transit as separate budgets?`,
    `In our seminar discussion, I argued that Smith's model understates switching costs. Short claim. Yet once you add search friction and multi-year lease lock-in, the empirical curve flattens sharply and households stay put even after a 15% rent hike. Overall, that explains why headline vacancy numbers look calmer than what renters actually feel.`
  ]
  const fp = computeStylometricFingerprint(humanSamples)
  assert.equal(fp.sampleCount, 2)
  assert.ok(fp.burstiness >= 0.4, `expected natural burstiness >= 0.4, got ${fp.burstiness}`)
  assert.ok(fp.contractionRate > 1.0, `expected contractions > 1%, got ${fp.contractionRate}`)
  assert.ok(fp.firstPersonRate > 1.5, `expected first-person rate > 1.5%, got ${fp.firstPersonRate}`)
  assert.ok(fp.topTransitions.includes('still') || fp.topTransitions.includes('yet') || fp.topTransitions.includes('overall'))
  const directive = formatStylometricDirective(fp)
  assert.ok(directive.includes('burstiness') && directive.includes('Preferred natural connectors'))
  console.log('✓ T8: Local stylometric fingerprint & directive passed')

  // 4. T9a — Pure-JS academic prose linter (write-good + cliché + burstiness detection)
  const roboticProse =
    "In today's fast-paced world, it is worth noting that urban planning delves into a multifaceted tapestry of evolving challenges. " +
    'This pivotal role serves as a testament to how cities navigate the complexities of an ever-evolving landscape. ' +
    'Furthermore, the policies were implemented by the council and were evaluated by committees. ' +
    'Moreover, the budgets were approved by voters and were distributed by agencies. ' +
    'In conclusion, this underscores the importance of holistic solutions in the realm of housing.'
  const badReport = lintAcademicProse(roboticProse)
  assert.ok(badReport.clichesFound.length >= 4, `expected >=4 clichés, got ${badReport.clichesFound.join(', ')}`)
  assert.ok(badReport.needsPolish, 'robotic cliché-heavy prose should trigger needsPolish')
  assert.ok(badReport.score < 70, `expected low craft score < 70, got ${badReport.score}`)

  const cleanProse =
    'Honolulu approved 1,420 multifamily permits in 2023, down 18% from the prior five-year average. ' +
    'That drop matters. When builders wait nine months for sewer-capacity clearance, financing costs eat the margin on mid-market units before a crane even arrives. ' +
    'Instead of adding another inclusionary mandate, the city council could cut review timelines by publishing pre-approved infill blueprints for transit corridors. ' +
    'Critics worry faster approvals strain water mains, yet the Board of Water Supply already tracks parcel-level capacity digitally.'
  const goodReport = lintAcademicProse(cleanProse)
  assert.equal(goodReport.clichesFound.length, 0, `clean prose should have 0 clichés, got ${goodReport.clichesFound.join(', ')}`)
  assert.equal(goodReport.needsPolish, false, `clean prose should not need polish (score=${goodReport.score})`)
  assert.ok(goodReport.score > badReport.score + 20)
  console.log('✓ T9a: Academic prose linter cleanly separates cliché prose from crisp human prose')

  // 5. T9b — Discipline-specific genre blueprints
  const econBp = selectGenreBlueprint('ECON 301', 'Policy Memo: Housing Subsidy Trade-Offs', 'Analyze fiscal cost and market elasticity.')
  assert.equal(econBp.id, 'econ-policy-memo')
  const stemBp = selectGenreBlueprint('CHEM 272', 'Titration Lab Report', 'State hypothesis, methodology, and error analysis.')
  assert.equal(stemBp.id, 'stem-empirical-report')
  const humBp = selectGenreBlueprint('HIST 281', 'Primary Source Essay on Reconstruction', 'Close reading of 1867 congressional debates.')
  assert.equal(humBp.id, 'humanities-essay')
  const block = formatGenreBlueprintBlock(econBp)
  assert.ok(block.includes('<genre_blueprint id="econ-policy-memo"') && block.includes('OPENING MOVE:'))
  console.log('✓ T9b: Discipline genre blueprints passed')

  console.log('\nALL WAVE 3 WRITING TESTS PASSED (5/5)')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
