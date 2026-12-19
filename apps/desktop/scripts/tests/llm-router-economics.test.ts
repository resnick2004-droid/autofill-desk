/**
 * Economics, prompt caching, USD cost metering, hosted-proxy mode, and D-1 env-var override tests
 * for `apps/desktop/electron/services/autofill/llm-router.ts`.
 *
 * Uses local `http.createServer` mock endpoints only — ZERO live API calls, $0 spent.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  detectProviderFromKey,
  estimateLlmCostUsd,
  generateStructuredJson,
  getModelPricingPer1M,
  providerDisplayName,
  resolveModelForProvider,
  setLlmAttemptObserver,
  setLlmUsageObserver,
  type LlmAttemptEvent,
  type LlmUsageEvent
} from '../../electron/services/autofill/llm-router'
import {
  getProviderCooldownRemainingMs,
  resetRateLimitPacerForTests
} from '../../electron/services/autofill/rate-limit'

interface CapturedRequest {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: Record<string, unknown>
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

async function startMockServer(
  handler: (
    captured: CapturedRequest,
    res: http.ServerResponse
  ) => void | Promise<void>
): Promise<{ port: number; requests: CapturedRequest[]; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = []
  const srv = http.createServer(async (req, res) => {
    try {
      const body = await readJsonBody(req)
      const captured: CapturedRequest = {
        method: req.method || 'GET',
        url: req.url || '/',
        headers: req.headers,
        body
      }
      requests.push(captured)
      await handler(captured, res)
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: String(err) }))
    }
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
  const addr = srv.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

function assertApproxUsd(actual: number | undefined, expected: number, label: string): void {
  assert.equal(typeof actual, 'number', `${label}: expected numeric USD`)
  assert.ok(
    Math.abs((actual ?? 0) - expected) < 1e-6,
    `${label}: expected $${expected.toFixed(6)}, got $${(actual ?? 0).toFixed(6)}`
  )
}

async function testAnthropicPromptCaching(): Promise<void> {
  resetRateLimitPacerForTests()
  let callIndex = 0
  const srv = await startMockServer((_req, res) => {
    callIndex++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (callIndex === 1) {
      // Uncached call (no cacheableContext)
      res.end(
        JSON.stringify({
          content: [{ type: 'text', text: '{"ok":"uncached"}' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1000, output_tokens: 250 }
        })
      )
      return
    }
    if (callIndex === 2) {
      // Cache creation turn: 12k uncached + 48k cache write = 60k total input
      res.end(
        JSON.stringify({
          content: [{ type: 'text', text: '{"ok":"cache-write"}' }],
          stop_reason: 'end_turn',
          usage: {
            input_tokens: 12_000,
            cache_creation_input_tokens: 48_000,
            cache_read_input_tokens: 0,
            output_tokens: 2_000
          }
        })
      )
      return
    }
    // Cache read turn: 12k uncached + 48k cache read = 60k total input
    res.end(
      JSON.stringify({
        content: [{ type: 'text', text: '{"ok":"cache-read"}' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 12_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 48_000,
          output_tokens: 2_000
        }
      })
    )
  })

  try {
    const endpoint = { anthropic: `http://127.0.0.1:${srv.port}/v1/messages` }
    const coursePackage = '<course_materials course="ECON 361">Static syllabus + 48k token readings...</course_materials>'

    // 1a) Backwards compatibility when cacheableContext is omitted: system stays plain string
    const rUncached = await generateStructuredJson({
      apiKey: 'sk-ant-api03-test-cache',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'You are an academic writer.',
      promptText: 'Draft outline.',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })
    assert.equal(rUncached.provider, 'anthropic')
    assert.equal(rUncached.model, 'claude-sonnet-5-5')
    assert.equal(typeof srv.requests[0].body.system, 'string', 'Without cacheableContext, Anthropic system stays string')
    assert.equal(srv.requests[0].headers['x-api-key'], 'sk-ant-api03-test-cache')
    assert.equal(rUncached.usage?.promptTokens, 1000)
    assert.equal(rUncached.usage?.completionTokens, 250)
    assert.equal(rUncached.usage?.cachedReadTokens, undefined)
    assert.equal(rUncached.usage?.cachedWriteTokens, undefined)
    // claude-sonnet-5-5: (1000 * $3 + 250 * $15) / 1e6 = $0.00675
    assertApproxUsd(rUncached.usage?.estimatedCostUsd, 0.00675, 'Anthropic uncached cost')

    // 1b) Cache creation turn with cacheableContext
    const rWrite = await generateStructuredJson({
      apiKey: 'sk-ant-api03-test-cache',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'You are an academic writer.',
      cacheableContext: coursePackage,
      promptText: 'Answer task 1.',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })
    const sysWrite = srv.requests[1].body.system as Array<{
      type: string
      text: string
      cache_control?: { type: string }
    }>
    assert.ok(Array.isArray(sysWrite) && sysWrite.length === 2, 'Anthropic system must be 2 content blocks when cacheableContext is set')
    assert.equal(sysWrite[0].type, 'text')
    assert.ok(sysWrite[0].text.includes('You are an academic writer.'))
    assert.equal(sysWrite[0].cache_control, undefined)
    assert.deepEqual(sysWrite[1], {
      type: 'text',
      text: coursePackage,
      cache_control: { type: 'ephemeral' }
    })
    const userMsgsWrite = srv.requests[1].body.messages as Array<{ role: string; content: Array<{ type: string; text?: string }> }>
    assert.equal(userMsgsWrite[0].content.length, 1)
    assert.equal(userMsgsWrite[0].content[0].text, 'Answer task 1.')
    assert.equal(rWrite.usage?.promptTokens, 60_000, 'Anthropic promptTokens normalized to total input (uncached + write + read)')
    assert.equal(rWrite.usage?.cachedWriteTokens, 48_000)
    assert.equal(rWrite.usage?.cachedReadTokens, 0)
    assert.equal(rWrite.usage?.completionTokens, 2_000)
    // (12k * $3 + 48k * $3.75 + 2k * $15) / 1e6 = $0.246
    assertApproxUsd(rWrite.usage?.estimatedCostUsd, 0.246, 'Anthropic cache-write cost')

    // 1c) Cache read turn with same cacheableContext
    const rRead = await generateStructuredJson({
      apiKey: 'sk-ant-api03-test-cache',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'You are an academic writer.',
      cacheableContext: coursePackage,
      promptText: 'Answer task 2.',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })
    assert.equal(rRead.usage?.promptTokens, 60_000)
    assert.equal(rRead.usage?.cachedReadTokens, 48_000)
    assert.equal(rRead.usage?.cachedWriteTokens, 0)
    // (12k * $3 + 48k * $0.30 + 2k * $15) / 1e6 = $0.0804
    assertApproxUsd(rRead.usage?.estimatedCostUsd, 0.0804, 'Anthropic 80% cache-read cost')

    const uncached60k = estimateLlmCostUsd('claude-sonnet-5-5', { promptTokens: 60_000, completionTokens: 2_000 })
    assertApproxUsd(uncached60k, 0.21, 'Anthropic 60k uncached baseline')
    assertApproxUsd(uncached60k - (rRead.usage?.estimatedCostUsd ?? 0), 0.1296, 'Anthropic 80% cache savings')
    assert.ok((rRead.usage?.estimatedCostUsd ?? 1) < uncached60k * 0.4, '80% cached 60k Anthropic call cuts total cost by >60%')

    console.log('✓ Test 1 passed: Anthropic cache_control blocks, cache read/write token normalization & cost savings')
  } finally {
    await srv.close()
  }
}

async function testOpenAiOpenRouterAndGeminiCaching(): Promise<void> {
  resetRateLimitPacerForTests()
  const srv = await startMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url.includes(':generateContent')) {
      res.end(
        JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: '{"ok":"gemini"}' }] }, finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 60_000,
            candidatesTokenCount: 1_500,
            thoughtsTokenCount: 500,
            cachedContentTokenCount: 48_000
          }
        })
      )
      return
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"ok":"openai-compat"}' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 60_000,
          completion_tokens: 2_000,
          prompt_tokens_details: {
            cached_tokens: 48_000
          }
        }
      })
    )
  })

  try {
    const coursePackage = '<course_materials>Deterministic static prefix for ECON 320</course_materials>'
    const dynamicPrompt = 'Write a 300-word reply for Week 10.'
    const sampleImg = { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=', caption: 'Figure 1' }

    // 2a) OpenAI: leading static prefix ahead of image + dynamic prompt, no cache_control
    const rOpenAi = await generateStructuredJson({
      apiKey: 'sk-proj-openai-cache-test',
      tier: 'deep',
      taskRole: 'solve-deep',
      systemInstruction: 'Solve accurately.',
      cacheableContext: coursePackage,
      promptText: dynamicPrompt,
      images: [sampleImg],
      signal: AbortSignal.timeout(5000),
      endpointOverride: { openai: `http://127.0.0.1:${srv.port}/openai` }
    })
    const openAiMessages = srv.requests[0].body.messages as Array<{
      role: string
      content: string | Array<{ type: string; text?: string; cache_control?: { type: string } }>
    }>
    assert.equal(openAiMessages[0].role, 'system')
    assert.equal(openAiMessages[1].role, 'user')
    const openAiParts = openAiMessages[1].content as Array<{
      type: string
      text?: string
      cache_control?: { type: string }
    }>
    assert.equal(openAiParts[0].type, 'text')
    assert.equal(openAiParts[0].text, coursePackage, 'OpenAI cacheableContext must be leading static prefix (index 0)')
    assert.equal(openAiParts[0].cache_control, undefined, 'Direct OpenAI must not send Anthropic cache_control')
    assert.equal(openAiParts[1].text, 'Figure 1')
    assert.equal(openAiParts[2].type, 'image_url')
    assert.equal(openAiParts[3].text, dynamicPrompt, 'Dynamic prompt must trail static prefix')
    assert.equal(rOpenAi.usage?.promptTokens, 60_000)
    assert.equal(rOpenAi.usage?.cachedReadTokens, 48_000)
    // gpt-6.2-sol: (12k * $2.50 + 48k * $0.625 + 2k * $10) / 1e6 = $0.08
    assertApproxUsd(rOpenAi.usage?.estimatedCostUsd, 0.08, 'OpenAI gpt-6.2-sol 80% cached cost')

    // 2b) OpenRouter Anthropic model (deliverable -> anthropic/claude-sonnet-5.5): emits cache_control ephemeral
    const rOrClaude = await generateStructuredJson({
      apiKey: 'sk-or-v1-openrouter-cache-test',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Draft deliverable.',
      cacheableContext: coursePackage,
      promptText: dynamicPrompt,
      signal: AbortSignal.timeout(5000),
      endpointOverride: { openrouter: `http://127.0.0.1:${srv.port}/openrouter-claude` }
    })
    assert.equal(rOrClaude.model, 'anthropic/claude-sonnet-5.5')
    assert.equal(srv.requests[1].headers['x-title'], 'AutoFill Desk')
    const orClaudeUser = (srv.requests[1].body.messages as Array<{ content: unknown }>)[1].content as Array<{
      type: string
      text?: string
      cache_control?: { type: string }
    }>
    assert.deepEqual(orClaudeUser[0], {
      type: 'text',
      text: coursePackage,
      cache_control: { type: 'ephemeral' }
    })
    assert.deepEqual(orClaudeUser[1], { type: 'text', text: dynamicPrompt })
    assert.equal(rOrClaude.usage?.cachedReadTokens, 48_000)
    assertApproxUsd(rOrClaude.usage?.estimatedCostUsd, 0.0804, 'OpenRouter Claude 80% cached cost')

    // 2c) OpenRouter non-Anthropic model (solve-turbo -> openai/gpt-6.1-terra): leading prefix, no cache_control
    const rOrOpenAi = await generateStructuredJson({
      apiKey: 'sk-or-v1-openrouter-cache-test',
      tier: 'turbo',
      taskRole: 'solve-turbo',
      systemInstruction: 'Solve fast.',
      cacheableContext: coursePackage,
      promptText: dynamicPrompt,
      signal: AbortSignal.timeout(5000),
      endpointOverride: { openrouter: `http://127.0.0.1:${srv.port}/openrouter-gpt` }
    })
    assert.equal(rOrOpenAi.model, 'openai/gpt-6.1-terra')
    const orGptUser = (srv.requests[2].body.messages as Array<{ content: unknown }>)[1].content as Array<{
      type: string
      text?: string
      cache_control?: { type: string }
    }>
    assert.equal(orGptUser[0].text, coursePackage)
    assert.equal(orGptUser[0].cache_control, undefined, 'OpenRouter non-Anthropic model must omit cache_control')

    // 2d) Gemini: leading static text part ahead of dynamic prompt + cachedContentTokenCount parsing
    const rGemini = await generateStructuredJson({
      apiKey: 'AIzaSyFakeGeminiCacheKey',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Write clearly.',
      cacheableContext: coursePackage,
      promptText: dynamicPrompt,
      signal: AbortSignal.timeout(5000),
      endpointOverride: { gemini: `http://127.0.0.1:${srv.port}` }
    })
    const geminiReq = srv.requests[3].body as {
      contents?: Array<{ parts?: Array<{ text?: string }> }>
    }
    const geminiParts = geminiReq.contents?.[0]?.parts ?? []
    assert.equal(geminiParts[0]?.text, coursePackage, 'Gemini cacheableContext must be leading text part (index 0)')
    assert.equal(geminiParts[geminiParts.length - 1]?.text, dynamicPrompt)
    assert.equal(rGemini.usage?.promptTokens, 60_000)
    assert.equal(rGemini.usage?.completionTokens, 2_000)
    assert.equal(rGemini.usage?.cachedReadTokens, 48_000)
    // gemini-3.5-flash: (12k * $0.30 + 48k * $0.03 + 2k * $2.50) / 1e6 = $0.01004
    assertApproxUsd(rGemini.usage?.estimatedCostUsd, 0.01004, 'Gemini Flash 80% cached cost')

    console.log('✓ Test 2 passed: OpenAI, OpenRouter (Claude cache_control + non-Claude), and Gemini implicit caching')
  } finally {
    await srv.close()
  }
}

async function testHostedProxyModeAndFailover(): Promise<void> {
  resetRateLimitPacerForTests()

  // Provider detection & display name checks (including preserving all existing prefixes)
  assert.equal(detectProviderFromKey('afd_live_abc123456'), 'hosted-proxy')
  assert.equal(detectProviderFromKey('afd_test_xyz987654'), 'hosted-proxy')
  assert.equal(providerDisplayName('hosted-proxy'), 'AutoFill Cloud')
  assert.equal(detectProviderFromKey('sk-or-v1-keep'), 'openrouter')
  assert.equal(detectProviderFromKey('sk-ant-api03-keep'), 'anthropic')
  assert.equal(detectProviderFromKey('sk-proj-keep'), 'openai')
  assert.equal(detectProviderFromKey('AIzaSyKeepGemini'), 'gemini')

  let proxyHits = 0
  let backupHits = 0
  let proxyMode: 'ok' | '429' | '503' = 'ok'

  const srv = await startMockServer((req, res) => {
    if (req.url === '/proxy') {
      proxyHits++
      if (proxyMode === '429') {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '30'
        })
        res.end(
          JSON.stringify({
            error: {
              message: `Rate limit exceeded for token ${String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')}`
            }
          })
        )
        return
      }
      if (proxyMode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Upstream proxy overloaded (503)' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          text: '{"answers":[{"id":"af_1","value":"7.42"}]}',
          model: 'anthropic/claude-sonnet-5.5',
          finishReason: 'stop',
          usage: {
            promptTokens: 50_000,
            completionTokens: 1_000,
            cachedReadTokens: 40_000
          }
        })
      )
      return
    }
    backupHits++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"answers":[{"id":"af_1","value":"backup-ok"}]}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1_000, completion_tokens: 200 }
      })
    )
  })

  const attempts: LlmAttemptEvent[] = []
  setLlmAttemptObserver((e) => attempts.push(e))
  const savedProxyEnv = process.env.AUTOFILL_PROXY_URL

  try {
    const proxyUrl = `http://127.0.0.1:${srv.port}/proxy`
    const backupUrl = `http://127.0.0.1:${srv.port}/backup`

    // 3a) HTTP 200 via proxyEndpoint + Bearer auth + full structured body parsing
    const rOk = await generateStructuredJson({
      apiKey: 'afd_live_student_token_001',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Return structured JSON.',
      cacheableContext: '<course_materials>Cached deck</course_materials>',
      promptText: 'Prepare slides.',
      images: [{ mimeType: 'image/png', dataBase64: 'AAAA', caption: 'Chart' }],
      thinkingLevel: 'MEDIUM',
      maxOutputTokens: 12_000,
      proxyEndpoint: proxyUrl,
      signal: AbortSignal.timeout(5000)
    })
    assert.equal(rOk.provider, 'hosted-proxy')
    assert.equal(rOk.model, 'anthropic/claude-sonnet-5.5')
    assert.equal(rOk.finishReason, 'stop')
    assert.equal(rOk.usedBackup, false)
    assert.ok(rOk.text.includes('7.42'))
    assert.equal(rOk.usage?.promptTokens, 50_000)
    assert.equal(rOk.usage?.cachedReadTokens, 40_000)
    assert.equal(rOk.usage?.completionTokens, 1_000)
    // (10k * $3 + 40k * $0.30 + 1k * $15) / 1e6 = $0.057
    assertApproxUsd(rOk.usage?.estimatedCostUsd, 0.057, 'Hosted-proxy upstream model cost')

    const req0 = srv.requests[0]
    assert.equal(req0.method, 'POST')
    assert.equal(req0.headers.authorization, 'Bearer afd_live_student_token_001')
    assert.equal(req0.body.tier, 'deep')
    assert.equal(req0.body.taskRole, 'deliverable')
    assert.equal(req0.body.systemInstruction, 'Return structured JSON.')
    assert.equal(req0.body.cacheableContext, '<course_materials>Cached deck</course_materials>')
    assert.equal(req0.body.promptText, 'Prepare slides.')
    assert.equal(req0.body.thinkingLevel, 'MEDIUM')
    assert.equal(req0.body.maxOutputTokens, 12_000)
    assert.ok(Array.isArray(req0.body.images) && req0.body.images.length === 1)

    // 3b) AUTOFILL_PROXY_URL env default works when proxyEndpoint and endpointOverride are absent
    process.env.AUTOFILL_PROXY_URL = proxyUrl
    const rEnv = await generateStructuredJson({
      apiKey: 'afd_test_env_token_002',
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Ping.',
      signal: AbortSignal.timeout(5000)
    })
    assert.equal(rEnv.provider, 'hosted-proxy')
    assert.equal(srv.requests[1].headers.authorization, 'Bearer afd_test_env_token_002')
    delete process.env.AUTOFILL_PROXY_URL

    // 3c) HTTP 429 -> attempt observer + secret redaction + cooldown + failover to OpenRouter backup
    proxyHits = 0
    backupHits = 0
    proxyMode = '429'
    const limitedKey = 'afd_live_rate_limited_secret999'
    const backupKey = 'sk-or-v1-healthy-backup'
    let failoverSeen = false

    const rFailover = await generateStructuredJson({
      apiKey: limitedKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      taskRole: 'solve-turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_1',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        'hosted-proxy': proxyUrl,
        openrouter: backupUrl
      },
      onFailover: (from, to) => {
        if (from === 'hosted-proxy' && to === 'openrouter') failoverSeen = true
      }
    })
    assert.equal(failoverSeen, true, 'Hosted-proxy HTTP 429 must trigger failover to backup')
    assert.equal(rFailover.usedBackup, true)
    assert.equal(rFailover.provider, 'openrouter')
    assert.ok(rFailover.text.includes('backup-ok'))
    assert.equal(proxyHits, 1)
    assert.equal(backupHits, 1)
    assert.ok(
      getProviderCooldownRemainingMs('hosted-proxy', limitedKey) > 0,
      'Hosted-proxy cooldown must be recorded after HTTP 429'
    )
    const proxyAttempt = attempts.find((a) => a.provider === 'hosted-proxy' && a.kind === 'rate-limit')
    assert.ok(proxyAttempt, 'Attempt observer must capture hosted-proxy HTTP 429')
    assert.equal(proxyAttempt?.keyRole, 'primary')
    assert.equal(proxyAttempt?.retryInSec, 30, 'Retry-After header should populate retryInSec')
    assert.ok(
      !proxyAttempt?.detail.includes('afd_live_rate_limited_secret999'),
      `Hosted-proxy token must be redacted from attempt logs: ${proxyAttempt?.detail}`
    )

    // 3d) Immediate follow-up routes directly to backup during active cooldown (0 proxy hits)
    proxyHits = 0
    backupHits = 0
    let cooldownFailoverReason = ''
    const rCooldown = await generateStructuredJson({
      apiKey: limitedKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      taskRole: 'solve-turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_2',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        'hosted-proxy': proxyUrl,
        openrouter: backupUrl
      },
      onFailover: (_from, _to, reason) => {
        cooldownFailoverReason = reason
      }
    })
    assert.equal(rCooldown.usedBackup, true)
    assert.equal(proxyHits, 0, 'Active cooldown must skip hosted-proxy and route directly to backup')
    assert.equal(backupHits, 1)
    assert.ok(cooldownFailoverReason.includes('cooldown'))

    // 3e) HTTP 503 -> attempt observer records 'busy' and fails over to backup
    proxyHits = 0
    backupHits = 0
    proxyMode = '503'
    const r503 = await generateStructuredJson({
      apiKey: 'afd_live_transient_503_key',
      backupApiKey: backupKey,
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_3',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        'hosted-proxy': proxyUrl,
        openrouter: backupUrl
      }
    })
    assert.equal(r503.usedBackup, true)
    assert.equal(r503.provider, 'openrouter')
    assert.ok(
      attempts.some((a) => a.provider === 'hosted-proxy' && a.kind === 'busy'),
      'Attempt observer must capture hosted-proxy HTTP 503 as busy'
    )

    console.log('✓ Test 3 passed: Hosted-proxy detection, Bearer auth, structured POST, 429/503 failover & cooldown')
  } finally {
    if (savedProxyEnv === undefined) delete process.env.AUTOFILL_PROXY_URL
    else process.env.AUTOFILL_PROXY_URL = savedProxyEnv
    setLlmAttemptObserver(null)
    resetRateLimitPacerForTests()
    await srv.close()
  }
}

async function testCostMeteringAndUsageObserver(): Promise<void> {
  resetRateLimitPacerForTests()

  // 4a) Exact uncached vs. 80% cached 60k-token course package pricing across all provider tiers
  const uncached60k = { promptTokens: 60_000, completionTokens: 2_000 }
  const cached80Pct60k = { promptTokens: 60_000, completionTokens: 2_000, cachedReadTokens: 48_000 }

  assertApproxUsd(estimateLlmCostUsd('claude-sonnet-5-5', uncached60k), 0.21, 'Claude Sonnet 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('claude-sonnet-5-5', cached80Pct60k), 0.0804, 'Claude Sonnet 60k 80% cached')
  assertApproxUsd(
    estimateLlmCostUsd('anthropic/claude-sonnet-5.5', cached80Pct60k),
    0.0804,
    'OpenRouter-prefixed Claude Sonnet matches direct rate'
  )

  assertApproxUsd(estimateLlmCostUsd('claude-opus-5-5', uncached60k), 0.35, 'Claude Opus 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('claude-opus-5-5', cached80Pct60k), 0.134, 'Claude Opus 60k 80% cached')

  assertApproxUsd(estimateLlmCostUsd('gemini-3.5-flash', uncached60k), 0.023, 'Gemini Flash 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('gemini-3.5-flash', cached80Pct60k), 0.01004, 'Gemini Flash 60k 80% cached')

  assertApproxUsd(estimateLlmCostUsd('gemini-3.5-flash-lite', uncached60k), 0.0068, 'Gemini Flash-Lite 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('gemini-3.5-flash-lite', cached80Pct60k), 0.00248, 'Gemini Flash-Lite 60k 80% cached')

  assertApproxUsd(estimateLlmCostUsd('google/gemini-4-neon', uncached60k), 0.095, 'Gemini Pro/Neon 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('google/gemini-4-neon', cached80Pct60k), 0.041, 'Gemini Pro/Neon 60k 80% cached')

  assertApproxUsd(estimateLlmCostUsd('gpt-6.2-sol', uncached60k), 0.17, 'OpenAI Sol 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('gpt-6.2-sol', cached80Pct60k), 0.08, 'OpenAI Sol 60k 80% cached')

  assertApproxUsd(estimateLlmCostUsd('gpt-6.1-terra', uncached60k), 0.068, 'OpenAI Terra 60k uncached')
  assertApproxUsd(estimateLlmCostUsd('gpt-6.1-terra', cached80Pct60k), 0.032, 'OpenAI Terra 60k 80% cached')

  assert.equal(estimateLlmCostUsd('mock-solver-v1', uncached60k), 0, 'Mock solver must cost $0')
  assert.equal(estimateLlmCostUsd('claude-sonnet-5-5', undefined), 0, 'Undefined usage costs $0')
  assert.ok(
    estimateLlmCostUsd('claude-sonnet-5-5', { promptTokens: 10_000, completionTokens: 500, cachedReadTokens: 20_000 }) > 0,
    'Over-reported cachedReadTokens must never produce negative cost'
  )
  assert.ok(getModelPricingPer1M('unknown-future-model-x').inputUsd > 0, 'Unknown model falls back to non-zero default tier')

  // 4b) setLlmUsageObserver telemetry across uncached + cached calls (and observer exception safety)
  let callNum = 0
  const srv = await startMockServer((_req, res) => {
    callNum++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: `{"turn":${callNum}}` }, finish_reason: 'stop' }],
        usage:
          callNum === 1
            ? { prompt_tokens: 60_000, completion_tokens: 2_000 }
            : { prompt_tokens: 60_000, completion_tokens: 2_000, prompt_tokens_details: { cached_tokens: 48_000 } }
      })
    )
  })

  const observed: LlmUsageEvent[] = []
  try {
    setLlmUsageObserver((e) => observed.push(e))
    const endpoint = { openrouter: `http://127.0.0.1:${srv.port}/or` }

    await generateStructuredJson({
      apiKey: 'sk-or-v1-usage-observer-test',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Return JSON.',
      promptText: 'Turn 1',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })

    await generateStructuredJson({
      apiKey: 'sk-or-v1-usage-observer-test',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Return JSON.',
      cacheableContext: 'Static 48k token course package',
      promptText: 'Turn 2',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })

    assert.equal(observed.length, 2, 'Observer must record every completed routed call')
    assert.equal(observed[0].provider, 'openrouter')
    assert.equal(observed[0].model, 'anthropic/claude-sonnet-5.5')
    assert.equal(observed[0].tier, 'deep')
    assert.equal(observed[0].taskRole, 'deliverable')
    assert.equal(observed[0].usedBackup, false)
    assert.ok(observed[0].latencyMs >= 0)
    assertApproxUsd(observed[0].usage.estimatedCostUsd, 0.21, 'Observer turn 1 uncached cost')
    assert.equal(observed[0].estimatedCacheSavingsUsd, 0)

    assertApproxUsd(observed[1].usage.estimatedCostUsd, 0.0804, 'Observer turn 2 cached cost')
    assertApproxUsd(observed[1].estimatedCacheSavingsUsd, 0.1296, 'Observer turn 2 cache savings')

    // Observer throwing must never break the LLM call
    setLlmUsageObserver(() => {
      throw new Error('Observer crash should be swallowed')
    })
    const safeRes = await generateStructuredJson({
      apiKey: 'sk-or-v1-usage-observer-test',
      tier: 'deep',
      taskRole: 'deliverable',
      systemInstruction: 'Return JSON.',
      promptText: 'Turn 3',
      signal: AbortSignal.timeout(5000),
      endpointOverride: endpoint
    })
    assert.ok(safeRes.text.includes('"turn":3'))

    console.log('✓ Test 4 passed: estimateLlmCostUsd 60k uncached vs 80% cached accuracy & setLlmUsageObserver telemetry')
  } finally {
    setLlmUsageObserver(null)
    await srv.close()
  }
}

async function testEnvVarFrontierModelOverrides(): Promise<void> {
  const envKeys = [
    'AUTOFILL_MODEL_GEMINI_DEEP',
    'AUTOFILL_MODEL_GEMINI_TURBO',
    'AUTOFILL_MODEL_GEMINI_DELIVERABLE',
    'AUTOFILL_MODEL_OPENAI_DEEP',
    'AUTOFILL_MODEL_OPENAI_TURBO',
    'AUTOFILL_MODEL_OPENAI_DELIVERABLE',
    'AUTOFILL_MODEL_ANTHROPIC_DEEP',
    'AUTOFILL_MODEL_ANTHROPIC_TURBO',
    'AUTOFILL_MODEL_ANTHROPIC_DELIVERABLE',
    'AUTOFILL_MODEL_OPENROUTER_DEEP',
    'AUTOFILL_MODEL_OPENROUTER_TURBO',
    'AUTOFILL_MODEL_OPENROUTER_DELIVERABLE'
  ] as const

  const saved: Record<string, string | undefined> = {}
  for (const k of envKeys) {
    saved[k] = process.env[k]
    delete process.env[k]
  }

  const srv = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 50 }
      })
    )
  })

  try {
    // 5a) Baseline defaults intact when env vars are unset
    assert.equal(resolveModelForProvider('gemini', 'deep', undefined, 'deliverable'), 'gemini-3.5-flash')
    assert.equal(resolveModelForProvider('gemini', 'turbo', undefined, 'solve-turbo'), 'gemini-3.5-flash-lite')
    assert.equal(resolveModelForProvider('openai', 'deep', undefined, 'solve-deep'), 'gpt-6.2-sol')
    assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'solve-deep'), 'claude-opus-5-5')
    // Anthropic API ids use dashes (claude-sonnet-5-5); dotted ids are rejected.
    assert.equal(resolveModelForProvider('anthropic', 'turbo', undefined, 'scan'), 'claude-haiku-5-5')
    assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'deliverable'), 'claude-sonnet-5-5')
    assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'deliverable'), 'anthropic/claude-sonnet-5.5')

    // 5b) *_DEEP overrides solve-deep & deep deliverables (even when geminiOverride is supplied)
    process.env.AUTOFILL_MODEL_GEMINI_DEEP = 'gemini-3.5-pro-bench'
    process.env.AUTOFILL_MODEL_OPENAI_DEEP = 'gpt-5.4-frontier'
    process.env.AUTOFILL_MODEL_ANTHROPIC_DEEP = 'claude-opus-4-6-bench'
    process.env.AUTOFILL_MODEL_OPENROUTER_DEEP = 'anthropic/claude-opus-4.6'

    assert.equal(resolveModelForProvider('gemini', 'deep', 'gemini-3.5-flash', 'solve-deep'), 'gemini-3.5-pro-bench')
    assert.equal(resolveModelForProvider('gemini', 'deep', 'gemini-3.5-flash', 'deliverable'), 'gemini-3.5-pro-bench')
    assert.equal(resolveModelForProvider('gemini', 'turbo', undefined, 'solve-turbo'), 'gemini-3.5-flash-lite', 'Turbo stays untouched when only DEEP is set')
    assert.equal(resolveModelForProvider('openai', 'deep', undefined, 'solve-deep'), 'gpt-5.4-frontier')
    assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'solve-deep'), 'claude-opus-4-6-bench')
    assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'solve-deep'), 'anthropic/claude-opus-4.6')

    // 5c) *_DELIVERABLE and *_TURBO override their specific lanes cleanly
    process.env.AUTOFILL_MODEL_GEMINI_DELIVERABLE = 'gemini-3.5-pro-writer'
    process.env.AUTOFILL_MODEL_GEMINI_TURBO = 'gemini-3.5-flash-turbo'
    process.env.AUTOFILL_MODEL_OPENAI_TURBO = 'gpt-5.4-mini'
    process.env.AUTOFILL_MODEL_ANTHROPIC_DELIVERABLE = 'claude-sonnet-4-6-writer'
    process.env.AUTOFILL_MODEL_OPENROUTER_DELIVERABLE = 'anthropic/claude-sonnet-4.6'

    assert.equal(resolveModelForProvider('gemini', 'deep', 'gemini-3.5-flash', 'deliverable'), 'gemini-3.5-pro-writer')
    assert.equal(resolveModelForProvider('gemini', 'deep', 'gemini-3.5-flash', 'solve-deep'), 'gemini-3.5-pro-bench')
    assert.equal(resolveModelForProvider('gemini', 'turbo', undefined, 'solve-turbo'), 'gemini-3.5-flash-turbo')
    assert.equal(resolveModelForProvider('openai', 'turbo', undefined, 'solve-turbo'), 'gpt-5.4-mini')
    assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'deliverable'), 'claude-sonnet-4-6-writer')
    assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'deliverable'), 'anthropic/claude-sonnet-4.6')

    // 5d) Per-request explicitOverride still beats env-var overrides
    assert.equal(
      resolveModelForProvider('openai', 'deep', undefined, 'solve-deep', 'explicit-ab-model'),
      'explicit-ab-model'
    )

    // 5e) End-to-end wire verification: env-var frontier model reaches provider HTTP payload
    const res = await generateStructuredJson({
      apiKey: 'sk-proj-env-override-wire',
      tier: 'deep',
      taskRole: 'solve-deep',
      systemInstruction: 'Return JSON.',
      promptText: 'Benchmark prompt.',
      signal: AbortSignal.timeout(5000),
      endpointOverride: { openai: `http://127.0.0.1:${srv.port}/openai` }
    })
    assert.equal(srv.requests[0].body.model, 'gpt-5.4-frontier')
    assert.equal(res.model, 'gpt-5.4-frontier')

    console.log('✓ Test 5 passed: D-1 env-var frontier model overrides (*_DEEP / *_TURBO / *_DELIVERABLE)')
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    await srv.close()
  }
}

async function main(): Promise<void> {
  await testAnthropicPromptCaching()
  await testOpenAiOpenRouterAndGeminiCaching()
  await testHostedProxyModeAndFailover()
  await testCostMeteringAndUsageObserver()
  await testEnvVarFrontierModelOverrides()
  console.log('\nALL LLM ROUTER ECONOMICS TESTS PASSED!')
}

main().catch((err) => {
  console.error('LLM ROUTER ECONOMICS TEST FAILURE:', err)
  process.exit(1)
})
