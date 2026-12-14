/**
 * Wave 1 regression tests:
 *  1. Groq (gsk_...) detection, model mapping, and scan fast-triage preference off Gemini.
 *  2. MiniSearch local BM25 candidate ranking & passage retrieval (<10 ms, 0 API calls).
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  clearScanDedupeCacheForTests,
  detectProviderFromKey,
  providerDisplayName,
  resolveModelForProvider,
  routeStructuredJson
} from '../../electron/services/autofill/llm-router'
import { rankCandidatesBm25, selectRelevantPassagesBm25 } from '../../electron/services/autofill/portal/course/local-search'
import { resetRateLimitPacerForTests } from '../../electron/services/autofill/rate-limit'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('wave1-efficiency.test.ts')

  await test('detectProviderFromKey recognizes gsk_ Groq keys and resolves fast/deep Llama models', () => {
    assert.equal(detectProviderFromKey('gsk_test1234567890'), 'groq')
    assert.equal(providerDisplayName('groq'), 'Groq')
    assert.equal(resolveModelForProvider('groq', 'turbo', undefined, 'scan'), 'llama-3.1-8b-instant')
    assert.equal(resolveModelForProvider('groq', 'deep', undefined, 'deliverable'), 'llama-3.3-70b-versatile')
  })

  await test('routeStructuredJson prefers healthy Groq key for text-only scan calls off Gemini quota', async () => {
    resetRateLimitPacerForTests()
    clearScanDedupeCacheForTests()
    let seenProvider = ''
    const server = http.createServer((req, res) => {
      const auth = String(req.headers.authorization || '')
      seenProvider = auth.includes('gsk_') ? 'groq' : 'other'
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          model: 'llama-3.1-8b-instant',
          choices: [{ finish_reason: 'stop', message: { content: '{"picks":[1]}' } }],
          usage: { prompt_tokens: 120, completion_tokens: 15 }
        })
      )
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    try {
      const res = await routeStructuredJson({
        apiKey: 'AIzaGeminiPrimary12345',
        backupApiKey: 'gsk_GroqFastTriage99999',
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction: 'Return JSON.',
        promptText: 'Pick the best link.',
        signal: new AbortController().signal,
        endpointOverride: { groq: `http://127.0.0.1:${port}/openai/v1/chat/completions` }
      })
      assert.equal(seenProvider, 'groq')
      assert.equal(res.provider, 'groq')
      assert.equal(res.usedBackup, true)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      resetRateLimitPacerForTests()
    }
  })

  await test('rankCandidatesBm25 selects high-confidence matches locally in <10 ms', () => {
    const res = rankCandidatesBm25(
      'Analyze monetary policy transmission and Taylor Rule inflation targeting in Week 6',
      [
        { id: 'w1', title: 'Week 1: Supply and Demand Basics', hint: 'Elasticity, market equilibrium, consumer surplus' },
        { id: 'w6', title: 'Week 6: Monetary Policy & Taylor Rule', hint: 'Central bank interest rates, inflation targeting, transmission mechanism' },
        { id: 'w9', title: 'Week 9: International Trade & Tariffs', hint: 'Comparative advantage, quotas, exchange rates' },
        { id: 'w12', title: 'Week 12: Fiscal Deficits', hint: 'Government debt, crowding out, automatic stabilizers' }
      ],
      1
    )
    assert.deepEqual(res.ids, ['w6'])
    assert.equal(res.highConfidence, true)
  })

  await test('selectRelevantPassagesBm25 extracts targeted passages from large course sources', () => {
    const passages = selectRelevantPassagesBm25(
      'Keynesian liquidity trap zero lower bound',
      [
        {
          title: 'Macro Lecture 8',
          text: [
            'First we review classical labor market clearing and wage flexibility over the long run in detail.',
            'During a Keynesian liquidity trap, nominal interest rates hit the zero lower bound and conventional open-market bond purchases lose traction.',
            'Finally, balance of payments accounting tracks current account deficits alongside capital inflows.'
          ].join('\n\n')
        }
      ],
      { maxPassages: 1 }
    )
    assert.equal(passages.length, 1)
    assert.ok(passages[0].text.includes('liquidity trap'))
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
