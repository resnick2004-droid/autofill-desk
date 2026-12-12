/**
 * Free outside research from open databases (OpenAlex + Wikipedia). Fake database responses and a
 * fake model, in two unrelated domains, so zero network/API calls. Checks: records parsed, only
 * retrieved text is used, unsupported facts dropped, citations built from the record, queries
 * stripped of anything personal.
 */
import assert from 'node:assert/strict'
import {
  abstractFromInvertedIndex,
  factSupported,
  openCitation,
  researchOpenSources,
  sanitizeQuery,
  searchOpenAlex,
  searchWikipedia,
  type JsonFetcher,
  type ModelJsonCall
} from '../../electron/services/autofill/portal/writing/open-research'
import type { TestSuite } from './suites'

const inverted = (text: string): Record<string, number[]> => {
  const idx: Record<string, number[]> = {}
  text.split(' ').forEach((w, i) => (idx[w] = [...(idx[w] || []), i]))
  return idx
}

const ABSTRACT_1 =
  'Island tourism economies depend heavily on visitor arrivals. Using monthly data from 2000 to 2019 we find that a 10 percent appreciation of the home currency reduces international arrivals by 4 percent while domestic arrivals rise slightly. Small tour operators adjust prices less than hotels and rely on repeat visitors and differentiated cultural experiences.'
const ABSTRACT_2 =
  'Minimum wage increases in hospitality raise labor costs for small firms. We study 312 tour and activity firms and find that most raised prices modestly rather than cutting staff, and that firms offering differentiated products passed more of the cost to customers than undifferentiated competitors in the same market.'
const WIKI =
  'Tourism in the islands is the largest single source of private capital. Visitor numbers grew steadily after statehood, fell sharply in 2020 during the pandemic, and recovered in 2022 and 2023. Concerns about overtourism, housing and environmental strain have shaped recent state policy.'

const openAlexPage = {
  results: [
    {
      id: 'https://openalex.org/W111',
      title: 'Exchange Rates and Island Tourism Demand',
      publication_year: 2021,
      doi: 'https://doi.org/10.1000/xyz111',
      primary_location: { source: { display_name: 'Tourism Economics' }, landing_page_url: 'https://example.org/a' },
      authorships: [{ author: { display_name: 'Leilani K. Akana' } }, { author: { display_name: 'Peter Morgan' } }],
      abstract_inverted_index: inverted(ABSTRACT_1)
    },
    {
      id: 'https://openalex.org/W222',
      title: 'Minimum Wages and Small Hospitality Firms',
      publication_year: 2019,
      doi: '',
      primary_location: { source: { display_name: 'Journal of Small Business' }, landing_page_url: 'https://example.org/b' },
      authorships: [{ author: { display_name: 'Ana Ruiz' } }, { author: { display_name: 'Bo Li' } }, { author: { display_name: 'C. Diaz' } }, { author: { display_name: 'D. Evans' } }],
      abstract_inverted_index: inverted(ABSTRACT_2)
    },
    { id: 'https://openalex.org/W333', title: 'No abstract here', publication_year: 2020, abstract_inverted_index: null }
  ]
}

export const suite: TestSuite = {
  name: 'Open research (OpenAlex + Wikipedia, facts only from retrieved text, citations from the record)',
  run: async (ctx) => {
    ctx.step?.('pure helpers')
    assert.equal(abstractFromInvertedIndex(inverted('a b a c')), 'a b a c')
    assert.equal(abstractFromInvertedIndex(null), '')
    assert.equal(sanitizeQuery('tourism jane.doe@school.edu 1234567 "exchange rate" OR (Hawaii)'), 'tourism exchange rate OR Hawaii')
    assert.ok(factSupported('A 10 percent appreciation reduces international arrivals by 4 percent', ABSTRACT_1))
    assert.ok(!factSupported('A 10 percent appreciation reduces international arrivals by 7 percent', ABSTRACT_1), 'a number not in the text fails')
    assert.ok(!factSupported('Visitors prefer luxury resorts over cultural tours in every market', ABSTRACT_1), 'claims from memory fail')

    ctx.step?.('database parsing')
    const calls: string[] = []
    const fetchJson: JsonFetcher = async (url) => {
      calls.push(url)
      if (url.startsWith('https://api.openalex.org/works')) return openAlexPage
      if (url.includes('list=search')) return { query: { search: [{ title: 'Tourism in the islands' }, { title: 'Disambig' }] } }
      if (url.includes('/page/summary/Tourism_in_the_islands')) return { type: 'standard', extract: WIKI, content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Tourism_in_the_islands' } } }
      if (url.includes('/page/summary/Disambig')) return { type: 'disambiguation', extract: 'x' }
      return null
    }
    const oa = await searchOpenAlex('island tourism exchange rate', fetchJson)
    assert.equal(oa.length, 2, 'record without abstract skipped')
    assert.equal(oa[0].year, '2021')
    assert.deepEqual(oa[0].authors, ['Leilani K. Akana', 'Peter Morgan'])
    assert.equal(oa[1].url, 'https://example.org/b', 'falls back to the landing page without a DOI')
    assert.match(calls[0], /search=island%20tourism%20exchange%20rate/)
    assert.ok(!calls[0].includes('mailto'), 'no contact details sent')
    const wp = await searchWikipedia('island tourism', fetchJson)
    assert.equal(wp.length, 1, 'disambiguation page skipped')
    assert.equal(openCitation(oa[0]), 'Akana, L. K., & Morgan, P. (2021). Exchange Rates and Island Tourism Demand. Tourism Economics. https://doi.org/10.1000/xyz111')
    assert.equal(openCitation(oa[1]), 'Ruiz, A., Li, B., Diaz, C., et al. (2019). Minimum Wages and Small Hospitality Firms. Journal of Small Business. https://example.org/b')
    assert.equal(openCitation(wp[0]), 'Wikipedia. (n.d.). Tourism in the islands. https://en.wikipedia.org/wiki/Tourism_in_the_islands')

    ctx.step?.('full flow with a fake model')
    const prompts: string[] = []
    const model: ModelJsonCall = async (req) => {
      prompts.push(req.prompt)
      if (/plan searches/.test(req.system)) return JSON.stringify({ queries: ['island tourism exchange rate', 'minimum wage tour operators', 'student@uni.edu'] })
      return JSON.stringify({
        picks: [
          { id: 'S1', facts: ['A 10 percent appreciation of the home currency reduces international arrivals by 4 percent', 'Domestic arrivals rise slightly'] },
          { id: 'S2', facts: ['Most of 312 tour and activity firms raised prices modestly rather than cutting staff', 'Firms lost 50 percent of revenue'] },
          { id: 'S3', facts: ['Visitor numbers fell sharply in 2020 during the pandemic and recovered in 2022 and 2023'] },
          { id: 'S9', facts: ['unknown id'] }
        ]
      })
    }
    const logs: string[] = []
    const res = await researchOpenSources({
      apiKey: 'AIza-test',
      assignmentTitle: 'Final Project',
      courseName: 'ECON 101',
      instructions: 'Use articles to explain how tourism changed over time.',
      signal: new AbortController().signal,
      onLog: (_l, m) => logs.push(m),
      callModel: model,
      fetchJson
    })
    assert.ok(res, logs.join(' | '))
    assert.deepEqual(res!.queries, ['island tourism exchange rate', 'minimum wage tour operators'], 'a query that was only an email is dropped')
    assert.equal(res!.sources.length, 3)
    assert.deepEqual(res!.sources[1].facts, ['Most of 312 tour and activity firms raised prices modestly rather than cutting staff'], 'unsupported fact dropped')
    assert.equal(res!.sources[2].publisher, 'Wikipedia')
    assert.match(res!.block, /open research databases/)
    assert.match(res!.block, /Cite as: Akana, L\. K\., & Morgan, P\. \(2021\)/)
    assert.ok(!/50 percent/.test(res!.block))
    assert.ok(logs.some((l) => /3 open source\(s\).*1 unsupported fact\(s\) dropped/.test(l)))

    ctx.step?.('failure paths return null, never throw')
    const nothing: JsonFetcher = async () => null
    assert.equal(
      await researchOpenSources({ apiKey: 'k', assignmentTitle: 't', courseName: '', instructions: 'Use articles.', signal: new AbortController().signal, callModel: model, fetchJson: nothing }),
      null,
      'databases unreachable'
    )
    assert.equal(
      await researchOpenSources({ apiKey: 'k', assignmentTitle: 't', courseName: '', instructions: 'Use articles.', signal: new AbortController().signal, callModel: async () => { throw new Error('429') }, fetchJson }),
      null,
      'model refused'
    )
    assert.equal(
      await researchOpenSources({
        apiKey: 'k', assignmentTitle: 't', courseName: '', instructions: 'Use articles.', signal: new AbortController().signal, fetchJson,
        callModel: async (req) => (/plan searches/.test(req.system) ? JSON.stringify({ queries: ['x y'] }) : JSON.stringify({ picks: [{ id: 'S1', facts: ['Totally invented claim about 99 resorts'] }] }))
      }),
      null,
      'every fact unsupported → nothing cited'
    )
  }
}
