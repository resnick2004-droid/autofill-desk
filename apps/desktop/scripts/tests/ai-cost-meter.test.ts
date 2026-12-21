/**
 * The AI cost meter tells the truth and misses no call (owner ask, NOT-77's "AI cost meter" part):
 * the price table matches the providers' pages (tiers, dated changes), every kind of call lands in
 * the usage log, and the eval report prices each case. No network and no key: fetch is a stand-in
 * that returns the usage figures a provider's reply carries.
 *
 * Expected dollars are worked by hand from the rates in the comments, never computed by the code
 * under test.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalGeminiProvider } from '../../electron/services/ai/local-gemini'
import {
  PRICES_READ_ON,
  WEB_SEARCH_FREE_QUERIES_PER_MONTH,
  getModelPricingPer1M,
  isModelPriced
} from '../../electron/services/autofill/llm-pricing'
import {
  clearScanDedupeCacheForTests,
  estimateLlmCostUsd,
  generateStructuredJson,
  setLlmUsageObserver,
  type LlmUsageEvent
} from '../../electron/services/autofill/llm-router'
import { AiUsageLog, readAiUsage, summarizeAiUsage, toAiUsageRecord, type AiUsageRecord } from '../../electron/services/autofill/quality/ai-usage-log'
import { formatEvalReport, measureModelUse } from '../../electron/services/autofill/eval/report'
import type { CapturedPackage } from '../../electron/services/autofill/eval/types'
import { resetRateLimitPacerForTests } from '../../electron/services/autofill/rate-limit'

function near(actual: number | undefined, expected: number, label: string): void {
  assert.ok(Math.abs((actual ?? NaN) - expected) < 1e-9, `${label}: expected $${expected}, got $${actual}`)
}

const realFetch = globalThis.fetch
function stubFetch(handler: (url: string) => Response): { urls: string[] } {
  const urls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    urls.push(url)
    return handler(url)
  }) as typeof fetch
  return { urls }
}
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const sse = (frames: unknown[]): Response =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })

function testPriceTable(): void {
  // Haiku 5.5: $0.10 in, $0.50 out; a prompt past 100k tokens bills every rate x5.
  near(estimateLlmCostUsd('claude-haiku-5-5', { promptTokens: 50_000, completionTokens: 1_000 }), 0.0055, 'Haiku under 100k') // 50k*0.10 + 1k*0.50 per 1M
  near(estimateLlmCostUsd('claude-haiku-5-5', { promptTokens: 150_000, completionTokens: 1_000 }), 0.0775, 'Haiku over 100k') // 150k*0.50 + 1k*2.50 per 1M
  near(estimateLlmCostUsd('anthropic/claude-haiku-5.5', { promptTokens: 150_000, completionTokens: 1_000 }), 0.0775, 'OpenRouter id, same rate')

  // The app's writer model: $0.30 in, $2.50 out, where the old table said $0.10 / $0.40.
  near(estimateLlmCostUsd('gemini-3.5-flash-lite', { promptTokens: 1_000_000, completionTokens: 100_000 }), 0.55, 'Flash-Lite 1M in + 100k out')

  // Gemini 3.6 Flash: introductory $0.75 / $3.75 through 2026-12-31, then $1.50 / $7.50.
  assert.equal(getModelPricingPer1M('gemini-3.6-flash', 0, '2026-12-31').inputUsd, 0.75)
  assert.equal(getModelPricingPer1M('gemini-3.6-flash', 0, '2027-01-01').inputUsd, 1.5)
  assert.equal(getModelPricingPer1M('gemini-3.6-flash', 0, '2027-01-01').outputUsd, 7.5)

  assert.equal(isModelPriced('gemini-3.5-flash-lite'), true)
  assert.equal(isModelPriced('some-future-model'), false)
  assert.ok(estimateLlmCostUsd('some-future-model', { promptTokens: 1_000, completionTokens: 100 }) > 0, 'an unpriced model is never free')
  assert.match(PRICES_READ_ON, /^2026-12-21$/)
}

async function testRepeatedScanIsNotBilledTwice(): Promise<void> {
  resetRateLimitPacerForTests()
  clearScanDedupeCacheForTests()
  const seen: LlmUsageEvent[] = []
  setLlmUsageObserver((e) => seen.push(e))
  const net = stubFetch(() => json({ choices: [{ message: { content: '{"items":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2_000, completion_tokens: 100 } }))
  try {
    const req = {
      apiKey: 'sk-proj-meter-test-key',
      tier: 'turbo' as const,
      taskRole: 'scan' as const,
      systemInstruction: 'List the assignments on this page.',
      promptText: 'Week 3 · Problem set 4 · due Friday',
      signal: AbortSignal.timeout(5000)
    }
    await generateStructuredJson(req)
    await generateStructuredJson(req)
    assert.equal(net.urls.length, 1, 'the repeat is answered from the saved reply: one request')
    assert.equal(seen.length, 2)
    near(seen[0].usage.estimatedCostUsd, 0.00025, 'first scan on gpt-6-luna') // 2000*0.10 + 100*0.50 per 1M
    assert.equal(seen[0].fromCache, false)
    assert.equal(seen[1].fromCache, true)
    assert.equal(seen[1].usage.estimatedCostUsd, 0, 'the repeat costs nothing')
    assert.equal(seen[1].request?.taskRole, 'scan')
  } finally {
    setLlmUsageObserver(null)
    globalThis.fetch = realFetch
    clearScanDedupeCacheForTests()
  }
}

async function testStealthStreamIsMetered(): Promise<void> {
  const seen: LlmUsageEvent[] = []
  setLlmUsageObserver((e) => seen.push(e))
  stubFetch(() =>
    sse([
      { type: 'message_start', message: { usage: { input_tokens: 1_000, cache_read_input_tokens: 4_000, cache_creation_input_tokens: 0, output_tokens: 1 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Reject H0.' } },
      { type: 'message_delta', usage: { output_tokens: 150 } }
    ])
  )
  try {
    const chunks: string[] = []
    const provider = new LocalGeminiProvider('sk-ant-meter-test-key', '')
    await provider.streamScreenAnalysis({ imageBase64: 'AAAA', signal: AbortSignal.timeout(5000), onChunk: (t) => chunks.push(t) })
    assert.deepEqual(chunks, ['Reject H0.'])
    assert.equal(seen.length, 1, 'the Stealth answer reaches the meter once')
    assert.equal(seen[0].purpose, 'stealth')
    assert.equal(seen[0].usage.promptTokens, 5_000, 'Claude counts cache reads apart from input; the meter counts all input')
    assert.equal(seen[0].usage.completionTokens, 150)
    // Sonnet 5.5 (the Anthropic vision model): 1,000 uncached in at $2 + 4,000 cached at $0.10 + 150 out at $10, per 1M
    near(seen[0].usage.estimatedCostUsd, 0.002 + 0.0004 + 0.0015, 'Stealth answer on Sonnet')
  } finally {
    setLlmUsageObserver(null)
    globalThis.fetch = realFetch
  }
}

function aRealCall(over: Partial<LlmUsageEvent> & { usage: LlmUsageEvent['usage'] }): LlmUsageEvent {
  return {
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    tier: 'turbo',
    usedBackup: false,
    latencyMs: 800,
    estimatedCacheSavingsUsd: 0,
    priceKnown: true,
    fromCache: false,
    ...over
  }
}

function testUsageLogCoversEveryCall(): void {
  const file = join(mkdtempSync(join(tmpdir(), 'ai-usage-')), 'ai-usage.jsonl')
  const log = new AiUsageLog(file)
  const at = new Date('2026-12-14T09:00:00Z')
  const calls: Array<[LlmUsageEvent, string, string | undefined]> = [
    [aRealCall({ usage: { promptTokens: 4_000, completionTokens: 2_500, estimatedCostUsd: 0.00745 } }), 'other', undefined], // daily check, no task running
    [aRealCall({ usage: { promptTokens: 120_000, completionTokens: 30_000, estimatedCostUsd: 0.111 } }), 'other', undefined], // Study reading
    [aRealCall({ model: 'claude-haiku-5-5', provider: 'anthropic', usage: { promptTokens: 5_000, completionTokens: 150, estimatedCostUsd: 0.000215 }, purpose: 'stealth' }), 'stealth', undefined],
    [aRealCall({ usage: { promptTokens: 26_000, completionTokens: 3_000, estimatedCostUsd: 0.0153 } }), 'answer', 'task-7'],
    [aRealCall({ model: 'mystery-model', priceKnown: false, usage: { promptTokens: 1_000, completionTokens: 100, estimatedCostUsd: 0.003 } }), 'other', undefined],
    [aRealCall({ usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 } }), 'navigation', undefined]
  ]
  for (const [ev, purpose, taskId] of calls) log.record(toAiUsageRecord(ev, purpose, taskId, at))
  const rows = readAiUsage(file)
  assert.equal(rows.length, 6, 'one line per call, with or without a running task')
  assert.deepEqual(rows.map((r) => r.taskId), [undefined, undefined, undefined, 'task-7', undefined, undefined])
  assert.equal(rows[4].priceUnknown, true)
  assert.equal(rows[5].tokensMissing, true, 'a reply with no token counts is flagged, not counted as free')
  assert.ok(!readFileSync(file, 'utf8').includes('Week 3'), 'no request text is written')

  const s = summarizeAiUsage(rows)
  assert.equal(s.calls, 6)
  assert.equal(s.byPurpose.stealth.calls, 1)
  assert.equal(s.byPurpose.other.calls, 3)
  near(s.byPurpose.answer.costUsd, 0.0153, 'cost of the one assignment answer')
  assert.equal(s.unpricedCalls, 1)
  assert.equal(s.tokensMissingCalls, 1)
  near(s.costUsd, 0.00745 + 0.111 + 0.000215 + 0.0153 + 0.003, 'total cost')
}

function testSearchFeeBeyondFreeAllowance(): void {
  const row = (n: number, month: string): AiUsageRecord => ({
    timestamp: `${month}-10T10:00:00.000Z`, purpose: 'research', provider: 'gemini', model: 'gemini-3.5-flash',
    promptTokens: 0, cachedReadTokens: 0, completionTokens: 0, costUsd: 0, searchQueries: n
  })
  // 5,100 searches in one month: 100 past the free 5,000 at $14 per 1,000 = $1.40; 4,000 in another month is free.
  assert.equal(WEB_SEARCH_FREE_QUERIES_PER_MONTH, 5_000)
  near(summarizeAiUsage([row(5_100, '2026-12'), row(4_000, '2027-01')]).searchFeeUsd, 1.4, 'search fee')
}

function testEvalReportPricesEachCase(): void {
  const prompt = 'Assignment 3: explain how the central limit theorem applies to sample means. '.repeat(52) // 4,004 chars
  const reply = '{"answers":[{"id":"q1","value":"The sample mean is approximately normal."}]}'.repeat(5) // 380 chars
  const call = (seq: number, model?: string): CapturedPackage['calls'][number] => ({
    seq, purpose: 'ranking', tier: 'turbo', taskRole: 'scan', systemInstruction: '', promptText: prompt,
    imageCount: 0, imageCaptions: [], webSearch: false, requestHash: `h${seq}`, answeredBy: model ? 'live' : 'cassette',
    ...(model ? { model } : {}), responseText: reply
  })
  // 1,001 input tokens and 95 output tokens per call.
  const stand = measureModelUse({ caseId: 'x', calls: [call(1)] })
  assert.equal(stand.outputTokens, 95)
  near(stand.estimatedCostUsd, 0.000538, 'default Flash-Lite') // 1001*0.30 + 95*2.50 per 1M
  const sonnet = measureModelUse({ caseId: 'x', calls: [call(1, 'claude-sonnet-5-5')] })
  near(sonnet.estimatedCostUsd, 0.002952, 'priced on the model that answered') // 1001*2 +  95*10 per 1M
  const text = formatEvalReport({
    runId: 'r', startedAt: '2026-12-21T00:00:00Z', codeRev: 'abc', llmMode: 'replay', failureCounts: {}, byTaskType: {}, byCourse: {},
    overall: { cases: 1, contextPass: 1, deliveryPass: 1, contextRecall: 1, sourcesPresent: 1, sourcesExpected: 1, requirementsPresent: 1, requirementsExpected: 1, noiseShare: 0, deliveryLanded: 1, callsPerCase: 1, maxCallTokens: 1001 },
    results: [{ caseId: 'stat101-d4', contextPass: true, deliveryPass: true, failures: [], modelUse: stand }]
  } as never)
  assert.match(text, /\| Case \| Requests \| By tier \| Largest call \(tokens\) \| All calls \(tokens\) \| Cost \(USD\) \|/)
  assert.match(text, /\| stat101-d4 \| 1 \| turbo 1 \| 1001 \| 1001 \| \$0\.0005 \|/)
  assert.match(text, /Cost: mean \$0\.0005 a case/)
  assert.ok(text.includes(PRICES_READ_ON))
}

async function main(): Promise<void> {
  testPriceTable()
  await testRepeatedScanIsNotBilledTwice()
  await testStealthStreamIsMetered()
  testUsageLogCoversEveryCall()
  testSearchFeeBeyondFreeAllowance()
  testEvalReportPricesEachCase()
  console.log('ai-cost-meter.test.ts')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
