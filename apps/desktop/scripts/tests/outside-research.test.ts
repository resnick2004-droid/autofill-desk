/**
 * Outside research (benchmark D1): when the instructions ask for articles/sources/data, one
 * Google-search call finds sources, and only pages the search actually retrieved are kept.
 * Synthetic data in several domains; the router test talks to a local fake Gemini server and the
 * page fetcher is faked, so zero network/API calls.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { generateStructuredJson } from '../../electron/services/autofill/llm-router'
import { getProviderCooldownRemainingMs } from '../../electron/services/autofill/rate-limit'
import {
  MAX_RESEARCH_SOURCES,
  RESEARCH_MISSING_STEP,
  asksForOutsideResearch,
  buildResearchBlock,
  domainOf,
  matchResearchSources,
  parseResearchNotes,
  researchOutsideSources,
  resetSearchRefusals,
  resolveWebSources,
  type PageFetcher
} from '../../electron/services/autofill/portal/writing/outside-research'
import type { TestSuite } from './suites'

const NOTES_TEXT = [
  'SOURCE: Regional Visitor Trends 2024 | State Tourism Office | 2024 | tourism.example.gov',
  '- Visitor arrivals rose 4% in 2024 compared with 2023.',
  '- Average daily spending per visitor reached $240.',
  '**SOURCE:** How Rising Wages Reshape Small Tour Operators | Coastal Business News | 2025 | www.coastnews.example.com',
  '- Several operators raised prices after the wage increase.',
  'SOURCE: Invented Report From Memory | Made Up Institute | 2023 | madeup.example.org',
  '- A figure nobody retrieved.',
  'SOURCE: Header without facts | Nobody | 2020 | empty.example.net'
].join('\n')

const REDIRECT = (n: number): string => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc${n}`

const fakeFetch: PageFetcher = async (uri) => {
  if (uri === REDIRECT(1)) return { finalUrl: 'https://tourism.example.gov/reports/visitor-trends-2024', html: '<html><head><title>Visitor Trends Report 2024 | State Tourism Office</title></head>' }
  if (uri === REDIRECT(2)) return { finalUrl: 'https://www.coastnews.example.com/2025/wages-tour-operators', html: '<title>Rising wages reshape small tour operators</title>' }
  return null // unreachable page
}

const RETRIEVED = [
  { uri: REDIRECT(1), title: 'tourism.example.gov' },
  { uri: REDIRECT(2), title: 'coastnews.example.com' },
  { uri: REDIRECT(3), title: 'otherblog.example.io' }
]

export const suite: TestSuite = {
  name: 'Outside research (asked-for articles found by web search; only retrieved pages cited)',
  run: async (ctx) => {
    ctx.step?.('asksForOutsideResearch')
    for (const yes of [
      'Explain how tourism has changed over time. Use articles, etc to explain',
      'Cite at least three credible sources in APA format.',
      'Support your argument with recent news articles and data.',
      'Conduct research on two competing firms in your industry.',
      'Your References slide must list all sources used, including any data, articles, blogs, and reports.',
      'Draw on outside sources where helpful.'
    ]) {
      assert.ok(asksForOutsideResearch(yes), `should ask: ${yes}`)
    }
    for (const no of [
      'What was your biggest takeaway from this course?',
      'Use the assigned articles in Module 3 to explain the concept.',
      'Support your answer with the reports posted in Week 4.',
      'Cite the course readings and lecture slides.',
      'Write 250 words and reply to two classmates.'
    ]) {
      assert.ok(!asksForOutsideResearch(no), `should not ask: ${no}`)
    }

    ctx.step?.('parse, domains, matching')
    const notes = parseResearchNotes(NOTES_TEXT)
    assert.equal(notes.length, 3, 'header without facts dropped')
    assert.equal(notes[1].domain, 'coastnews.example.com')
    assert.equal(notes[1].title, 'How Rising Wages Reshape Small Tour Operators')
    assert.equal(domainOf('https://www.Example.gov/x?y=1'), 'example.gov')
    assert.equal(domainOf('sub.example.org'), 'sub.example.org')

    const pages = await resolveWebSources(RETRIEVED, fakeFetch)
    assert.equal(pages.length, 3)
    assert.equal(pages[0].url, 'https://tourism.example.gov/reports/visitor-trends-2024')
    assert.equal(pages[2].url, '', 'unreachable page: no URL, but its site is still known')
    const sources = matchResearchSources(notes, pages)
    assert.deepEqual(
      sources.map((s) => s.publisher),
      ['State Tourism Office', 'Coastal Business News'],
      'the source listed from memory (not retrieved) is dropped'
    )
    assert.equal(sources[0].title, 'Visitor Trends Report 2024', 'real page title used, site suffix trimmed')
    assert.equal(sources[0].citation, 'State Tourism Office. (2024). Visitor Trends Report 2024. https://tourism.example.gov/reports/visitor-trends-2024')
    assert.ok(!sources.some((s) => /vertexaisearch/.test(s.url)), 'never cite Google redirect links')
    const block = buildResearchBlock(sources)
    assert.match(block, /OUTSIDE RESEARCH/)
    assert.match(block, /Cite as: Coastal Business News\. \(2025\)/)
    assert.match(block, /Visitor arrivals rose 4%/)
    assert.ok(!/Invented Report/.test(block))
    assert.ok(MAX_RESEARCH_SOURCES >= 3)

    ctx.step?.('researchOutsideSources: success and every failure path')
    resetSearchRefusals()
    const ac = new AbortController()
    const logs: string[] = []
    const base = {
      apiKey: 'AIza-test',
      assignmentTitle: 'Final Project',
      courseName: 'ECON 101',
      instructions: 'Use articles to explain how the industry changed.',
      signal: ac.signal,
      onLog: (_l: string, m: string) => logs.push(m),
      fetchPage: fakeFetch,
      openResearch: async () => null
    }
    let prompt = ''
    const ok = await researchOutsideSources({
      ...base,
      search: async (req) => {
        prompt = `${req.system}\n${req.prompt}`
        return { text: NOTES_TEXT, webSources: RETRIEVED, searchQueries: ['visitor trends 2024'] }
      }
    })
    assert.ok(ok)
    assert.equal(ok!.sources.length, 2)
    assert.deepEqual(ok!.queries, ['visitor trends 2024'])
    assert.match(prompt, /ONLY pages your searches return/)
    assert.match(prompt, /Use articles to explain/)
    assert.ok(logs.some((l) => /\[Research\] 2 retrieved source\(s\).*1 not retrieved, dropped/.test(l)))

    assert.equal(await researchOutsideSources({ ...base, search: async () => ({ text: NOTES_TEXT, webSources: [] }) }), null, 'no retrieved pages → nothing cited')
    assert.equal(await researchOutsideSources({ ...base, search: async () => ({ text: NOTES_TEXT }) }), null, 'provider without search (failover) → nothing cited')
    assert.equal(
      await researchOutsideSources({ ...base, search: async () => { throw new Error('429 RESOURCE_EXHAUSTED: search quota') } }),
      null,
      'daily search cap → null, never throws'
    )
    assert.ok(logs.some((l) => l.startsWith('[Research] Google search unavailable (429')))
    let searchedAgain = false
    assert.equal(
      await researchOutsideSources({ ...base, search: async () => { searchedAgain = true; return { text: NOTES_TEXT, webSources: RETRIEVED } } }),
      null
    )
    assert.ok(!searchedAgain, 'after a refusal the key is not asked to search again (saves free calls)')
    assert.ok(logs.some((l) => /refused on this key earlier/.test(l)))
    resetSearchRefusals()
    assert.ok(await researchOutsideSources({ ...base, search: async () => ({ text: NOTES_TEXT, webSources: RETRIEVED }) }), 'backoff clears')
    assert.equal(await researchOutsideSources({ ...base, apiKey: 'sk-ant-xyz' }), null, 'non-Gemini key: skipped')
    assert.match(RESEARCH_MISSING_STEP, /outside sources/)

    // Google refused → the open databases run instead
    resetSearchRefusals()
    let openCalled = 0
    const viaOpen = await researchOutsideSources({
      ...base,
      search: async () => { throw new Error('429 RESOURCE_EXHAUSTED') },
      openResearch: async () => {
        openCalled++
        return { block: 'OUTSIDE RESEARCH (found in open research databases…)', sources: [], queries: ['q'] }
      }
    })
    assert.equal(openCalled, 1)
    assert.match(viaOpen!.block, /open research databases/)
    // Google worked → open databases not asked
    resetSearchRefusals()
    openCalled = 0
    await researchOutsideSources({
      ...base,
      search: async () => ({ text: NOTES_TEXT, webSources: RETRIEVED }),
      openResearch: async () => { openCalled++; return null }
    })
    assert.equal(openCalled, 0)
    resetSearchRefusals()

    ctx.step?.('router sends the Google Search tool and returns retrieved pages')
    let body: Record<string, unknown> = {}
    const srv = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        body = JSON.parse(raw || '{}')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: { role: 'model', parts: [{ text: NOTES_TEXT }] },
                finishReason: 'STOP',
                groundingMetadata: {
                  webSearchQueries: ['visitor trends 2024'],
                  groundingChunks: [{ web: { uri: REDIRECT(1), title: 'tourism.example.gov' } }, { web: { uri: REDIRECT(1), title: 'dup' } }, { web: { uri: REDIRECT(2), title: 'coastnews.example.com' } }]
                }
              }
            ]
          })
        )
      })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    try {
      const port = (srv.address() as { port: number }).port
      const res = await generateStructuredJson({
        apiKey: 'AIza-test',
        tier: 'turbo',
        taskRole: 'scan',
        webSearch: true,
        systemInstruction: 'sys',
        promptText: 'find sources',
        signal: new AbortController().signal,
        endpointOverride: { gemini: `http://127.0.0.1:${port}` }
      })
      const raw = JSON.stringify(body)
      assert.match(raw, /"googleSearch":\{\}/, 'search tool requested')
      assert.ok(!/application\/json/.test(raw), 'no JSON mode with the search tool')
      assert.deepEqual(res.webSources?.map((s) => s.uri), [REDIRECT(1), REDIRECT(2)], 'deduped retrieved pages')
      assert.deepEqual(res.searchQueries, ['visitor trends 2024'])
      const plain = await generateStructuredJson({
        apiKey: 'AIza-test',
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction: 'sys',
        promptText: '{}',
        signal: new AbortController().signal,
        endpointOverride: { gemini: `http://127.0.0.1:${port}` }
      })
      assert.ok(!/googleSearch/.test(JSON.stringify(body)), 'ordinary calls never search')
      assert.equal(plain.webSources, undefined)
    } finally {
      srv.close()
    }

    ctx.step?.('a refused search never cools down the key for ordinary calls')
    const refuse = http.createServer((req, res) => {
      req.on('data', () => undefined)
      req.on('end', () => {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota (search test).' } }))
      })
    })
    await new Promise<void>((r) => refuse.listen(0, '127.0.0.1', () => r()))
    try {
      const port = (refuse.address() as { port: number }).port
      const key = 'AIza-search-cooldown-test'
      await assert.rejects(
        generateStructuredJson({
          apiKey: key,
          tier: 'turbo',
          taskRole: 'scan',
          webSearch: true,
          systemInstruction: 'sys',
          promptText: 'find sources',
          signal: new AbortController().signal,
          endpointOverride: { gemini: `http://127.0.0.1:${port}` }
        })
      )
      assert.equal(getProviderCooldownRemainingMs('gemini', key), 0, 'no key-wide cooldown from a search refusal')
    } finally {
      refuse.close()
    }
  }
}
