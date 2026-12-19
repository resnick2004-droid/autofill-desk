/**
 * Regression tests for multi-key failover pool (4+ keys), direct-to-healthy routing during
 * 429 cooldowns, read-only scan deduplication, and ProgressPosition timer preservation on Pause/Resume.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  clearScanDedupeCacheForTests,
  parseApiKeyPool,
  routeStructuredJson
} from '../../electron/services/autofill/llm-router'
import { ProgressPosition } from '../../electron/services/autofill/progress-position'
import { resetRateLimitPacerForTests } from '../../electron/services/autofill/rate-limit'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function withMockOpenAiServer(
  handler: (authHeader: string, body: string) => { status: number; body: unknown }
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += String(chunk)
    })
    req.on('end', () => {
      const out = handler(String(req.headers.authorization || ''), raw)
      res.writeHead(out.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${addr.port}/v1/chat/completions`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function main(): Promise<void> {
  console.log('key-pool-failover.test.ts')

  await test('parseApiKeyPool parses newline/comma-separated failover keys and deduplicates', () => {
    const pool = parseApiKeyPool(
      'AIzaPrimary00001',
      'AIzaBackup00002\nAIzaPrimary00001, sk-or-v1-backup3 , sk-ant-backup4'
    )
    assert.equal(pool.length, 4)
    assert.deepEqual(
      pool.map((p) => [p.key, p.provider, p.isPrimary]),
      [
        ['AIzaPrimary00001', 'gemini', true],
        ['AIzaBackup00002', 'gemini', false],
        ['sk-or-v1-backup3', 'openrouter', false],
        ['sk-ant-backup4', 'anthropic', false]
      ]
    )
  })

  await test('4-key pool rotates through Keys 1->2->3->4 on 429/503 and routes directly to Key 4 next call', async () => {
    resetRateLimitPacerForTests()
    clearScanDedupeCacheForTests()
    const hits: string[] = []
    const srv = await withMockOpenAiServer((auth) => {
      const token = auth.replace(/^Bearer\s+/i, '')
      hits.push(token)
      if (token === 'sk-key1-ratelimited' || token === 'sk-key3-ratelimited') {
        return { status: 429, body: { error: { message: '429 rate limit exceeded, retry in 30s' } } }
      }
      if (token === 'sk-key2-overloaded') {
        return { status: 503, body: { error: { message: '503 service unavailable' } } }
      }
      return {
        status: 200,
        body: {
          model: 'gpt-6-luna',
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":true,"key":"4"}' } }],
          usage: { prompt_tokens: 50, completion_tokens: 10 }
        }
      }
    })

    try {
      const ctl = new AbortController()
      const backupBundle = ['sk-key2-overloaded', 'sk-key3-ratelimited', 'sk-key4-healthy'].join('\n')

      // Call 1: cascades through key 1 (429) -> key 2 (503) -> key 3 (429) -> key 4 (200)
      const first = await routeStructuredJson({
        apiKey: 'sk-key1-ratelimited',
        backupApiKey: backupBundle,
        tier: 'turbo',
        taskRole: 'solve-turbo',
        systemInstruction: 'Return JSON.',
        promptText: 'Solve 1',
        signal: ctl.signal,
        endpointOverride: { openai: srv.url }
      })
      assert.equal(first.text, '{"ok":true,"key":"4"}')
      assert.equal(first.usedBackup, true)
      assert.deepEqual(hits, [
        'sk-key1-ratelimited',
        'sk-key2-overloaded',
        'sk-key3-ratelimited',
        'sk-key4-healthy'
      ])

      // Call 2: keys 1 & 3 are in active 429 cooldown — should skip them completely!
      hits.length = 0
      const second = await routeStructuredJson({
        apiKey: 'sk-key1-ratelimited',
        backupApiKey: backupBundle,
        tier: 'turbo',
        taskRole: 'solve-turbo',
        systemInstruction: 'Return JSON.',
        promptText: 'Solve 2',
        signal: ctl.signal,
        endpointOverride: { openai: srv.url }
      })
      assert.equal(second.text, '{"ok":true,"key":"4"}')
      assert.equal(hits.includes('sk-key1-ratelimited'), false, 'Cooling Key 1 must be skipped')
      assert.equal(hits.includes('sk-key3-ratelimited'), false, 'Cooling Key 3 must be skipped')
      assert.equal(hits[hits.length - 1], 'sk-key4-healthy')
    } finally {
      await srv.close()
      resetRateLimitPacerForTests()
    }
  })

  await test('ProgressPosition.restore preserves stepStartedAt across Pause -> Resume', () => {
    let clock = 10_000
    const pos = new ProgressPosition(() => clock)
    pos.startTask({ course: 'ECON 210', task: 'Essay 1', taskIndex: 1, taskTotal: 2 })
    clock = 15_000
    pos.step('writing')
    const saved = pos.current()
    assert.ok(saved)
    assert.equal(saved.stepStartedAt, 15_000)

    // Simulate a 40s pause then resume
    clock = 55_000
    pos.step('waiting', { slowBecause: 'rate-limit' })
    assert.equal(pos.stepNow, 'waiting')

    pos.restore(saved)
    const after = pos.current()
    assert.equal(after?.step, 'writing')
    assert.equal(after?.stepStartedAt, 15_000, 'Elapsed writing timer must NOT reset to 0s on Resume')
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

