/**
 * Self-contained mock-upstream tests for POST /v1/llm/structured (Track G).
 * Zero external network calls ($0).
 */
import assert from 'node:assert/strict'
import { createApiApp } from '../src/index.js'
import type { ApiConfig } from '../src/config/env.js'
import { StructuredProxyGuardrails } from '../src/routes/structured-llm.js'

function baseConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    port: 0,
    geminiApiKey: '',
    geminiModel: 'gemini-2.5-flash',
    anthropicApiKey: '',
    openaiApiKey: '',
    openrouterApiKey: '',
    proxyUpstreamProvider: 'auto',
    proxyModelFast: '',
    proxyModelDeep: '',
    proxyModelWriter: '',
    proxyRpmLimit: 30,
    proxyDailyTokenCap: 1_500_000,
    proxyDailyUsdCap: 2.5,
    proxyStaticTokens: [],
    devBypassAuth: false,
    supabaseUrl: '',
    supabaseServiceRoleKey: '',
    billingWebhookSecret: '',
    ...overrides
  }
}

function makeMockFetch(
  handler: (url: string, init: RequestInit) => { status?: number; headers?: Record<string, string>; body: unknown }
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const out = handler(url, init ?? {})
    const bodyStr = typeof out.body === 'string' ? out.body : JSON.stringify(out.body)
    return new Response(bodyStr, {
      status: out.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(out.headers ?? {}) }
    })
  }) as typeof fetch
}

let passed = 0
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('test-structured-proxy.ts')

  await test('rejects unauthenticated requests when devBypassAuth is false', async () => {
    const app = createApiApp(baseConfig({ anthropicApiKey: 'sk-ant-mock', proxyStaticTokens: ['afd_test_secret01'] }))
    const res = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'fast', systemInstruction: 'sys', promptText: 'hi' })
      })
    )
    assert.equal(res.status, 401)
  })

  await test('rejects invalid payloads with 400', async () => {
    const app = createApiApp(baseConfig({ devBypassAuth: true, anthropicApiKey: 'sk-ant-mock' }))
    const res = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'invalid', systemInstruction: '', promptText: 'hi' })
      })
    )
    assert.equal(res.status, 400)
  })

  await test('forwards to Anthropic with ephemeral cache_control and returns cached usage + USD cost', async () => {
    let seenUrl = ''
    let seenBody: Record<string, unknown> = {}
    let seenHeaders: Record<string, string> = {}
    const fetchImpl = makeMockFetch((url, init) => {
      seenUrl = url
      seenBody = JSON.parse(String(init.body)) as Record<string, unknown>
      seenHeaders = (init.headers ?? {}) as Record<string, string>
      return {
        body: {
          model: 'claude-sonnet-4-20250514',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '{"answer":"grounded"}' }],
          usage: {
            input_tokens: 500,
            output_tokens: 200,
            cache_read_input_tokens: 4000,
            cache_creation_input_tokens: 1000
          }
        }
      }
    })
    const app = createApiApp(
      baseConfig({
        anthropicApiKey: 'sk-ant-mock',
        proxyStaticTokens: ['afd_live_beta1234']
      }),
      { fetchImpl }
    )
    const res = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer afd_live_beta1234'
        },
        body: JSON.stringify({
          tier: 'deep',
          taskRole: 'writer',
          systemInstruction: 'Return JSON.',
          cacheableContext: 'Course syllabus & chapter 4 notes...',
          promptText: 'Draft thesis.'
        })
      })
    )
    assert.equal(res.status, 200)
    assert.equal(seenUrl, 'https://api.anthropic.com/v1/messages')
    assert.equal(seenHeaders['x-api-key'], 'sk-ant-mock')
    const sysBlocks = seenBody.system as Array<{ text: string; cache_control?: { type: string } }>
    assert.equal(sysBlocks.length, 2)
    assert.deepEqual(sysBlocks[1].cache_control, { type: 'ephemeral' })

    const json = (await res.json()) as {
      text: string
      model: string
      usage: { promptTokens: number; completionTokens: number; cachedReadTokens: number; cachedWriteTokens: number; estimatedCostUsd: number }
    }
    assert.equal(json.text, '{"answer":"grounded"}')
    assert.equal(json.model, 'claude-sonnet-4-20250514')
    assert.equal(json.usage.promptTokens, 5500)
    assert.equal(json.usage.completionTokens, 200)
    assert.equal(json.usage.cachedReadTokens, 4000)
    assert.equal(json.usage.cachedWriteTokens, 1000)
    assert.ok(json.usage.estimatedCostUsd > 0)
  })

  await test('forwards to OpenAI with leading cacheableContext prefix and parses cached_tokens', async () => {
    let seenBody: Record<string, unknown> = {}
    const fetchImpl = makeMockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return {
        body: {
          model: 'gpt-4o-mini',
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
          usage: {
            prompt_tokens: 3000,
            completion_tokens: 150,
            prompt_tokens_details: { cached_tokens: 2000 }
          }
        }
      }
    })
    const app = createApiApp(
      baseConfig({
        devBypassAuth: true,
        openaiApiKey: 'sk-openai-mock',
        proxyUpstreamProvider: 'openai'
      }),
      { fetchImpl }
    )
    const res = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tier: 'fast',
          systemInstruction: 'Return JSON.',
          cacheableContext: 'Shared rubric',
          promptText: 'Solve Q1'
        })
      })
    )
    assert.equal(res.status, 200)
    const messages = seenBody.messages as Array<{ role: string; content: Array<{ type: string; text: string }> }>
    assert.equal(messages[1].content[0].text, 'Shared rubric')
    const json = (await res.json()) as { usage: { cachedReadTokens: number } }
    assert.equal(json.usage.cachedReadTokens, 2000)
  })

  await test('forwards to Gemini and extracts cachedContentTokenCount', async () => {
    let seenUrl = ''
    const fetchImpl = makeMockFetch((url) => {
      seenUrl = url
      return {
        body: {
          modelVersion: 'gemini-2.5-flash',
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"score":10}' }] } }],
          usageMetadata: {
            promptTokenCount: 2400,
            candidatesTokenCount: 80,
            cachedContentTokenCount: 1600
          }
        }
      }
    })
    const app = createApiApp(
      baseConfig({
        devBypassAuth: true,
        geminiApiKey: 'AIza-mock-key',
        proxyUpstreamProvider: 'gemini'
      }),
      { fetchImpl }
    )
    const res = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tier: 'fast',
          systemInstruction: 'Return JSON.',
          cacheableContext: 'Course packet',
          promptText: 'Answer Q2'
        })
      })
    )
    assert.equal(res.status, 200)
    assert.ok(seenUrl.includes(':generateContent?key=AIza-mock-key'))
    const json = (await res.json()) as { text: string; usage: { cachedReadTokens: number } }
    assert.equal(json.text, '{"score":10}')
    assert.equal(json.usage.cachedReadTokens, 1600)
  })

  await test('enforces per-user RPM limit and returns 429 with numeric Retry-After', async () => {
    let nowMs = 1_700_000_000_000
    const guardrails = new StructuredProxyGuardrails(
      { rpmLimit: 2, dailyTokenCap: 1_000_000, dailyUsdCap: 10 },
      () => nowMs
    )
    const fetchImpl = makeMockFetch(() => ({
      body: {
        model: 'gpt-4o-mini',
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":1}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      }
    }))
    const app = createApiApp(baseConfig({ devBypassAuth: true, openaiApiKey: 'sk-mock' }), {
      guardrails,
      fetchImpl
    })
    const makeReq = () =>
      app.fetch(
        new Request('http://localhost/v1/llm/structured', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tier: 'fast', systemInstruction: 'sys', promptText: 'hi' })
        })
      )
    assert.equal((await makeReq()).status, 200)
    assert.equal((await makeReq()).status, 200)
    const third = await makeReq()
    assert.equal(third.status, 429)
    const retryAfter = Number(third.headers.get('retry-after'))
    assert.ok(retryAfter >= 1 && retryAfter <= 60)

    // After 61 seconds, window clears
    nowMs += 61_000
    assert.equal((await makeReq()).status, 200)
  })

  await test('enforces per-user daily USD cap and passes through upstream 429 Retry-After', async () => {
    const guardrails = new StructuredProxyGuardrails({
      rpmLimit: 30,
      dailyTokenCap: 1_000_000,
      dailyUsdCap: 0.01
    })
    const fetchImpl = makeMockFetch(() => ({
      body: {
        model: 'claude-sonnet-4-20250514',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '{"ok":true}' }],
        usage: { input_tokens: 5000, output_tokens: 1000 } // > $0.01
      }
    }))
    const app = createApiApp(baseConfig({ devBypassAuth: true, anthropicApiKey: 'sk-ant-mock' }), {
      guardrails,
      fetchImpl
    })
    const first = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'deep', systemInstruction: 'sys', promptText: 'hi' })
      })
    )
    assert.equal(first.status, 200)

    const second = await app.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'deep', systemInstruction: 'sys', promptText: 'hi' })
      })
    )
    assert.equal(second.status, 429)
    const body = (await second.json()) as { code: string }
    assert.equal(body.code, 'daily_budget')

    // Upstream 429 pass-through
    const app429 = createApiApp(baseConfig({ devBypassAuth: true, openaiApiKey: 'sk-mock' }), {
      fetchImpl: makeMockFetch(() => ({
        status: 429,
        headers: { 'retry-after': '17' },
        body: { error: { message: 'rate limited upstream' } }
      }))
    })
    const upstream429 = await app429.fetch(
      new Request('http://localhost/v1/llm/structured', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'fast', systemInstruction: 'sys', promptText: 'hi' })
      })
    )
    assert.equal(upstream429.status, 429)
    assert.equal(upstream429.headers.get('retry-after'), '17')
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
