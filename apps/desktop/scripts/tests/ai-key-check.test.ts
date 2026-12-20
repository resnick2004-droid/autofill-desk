/**
 * The first-run key test (task NOT-38 part ai-setup: "a test call that says plainly whether it works",
 * "never print or log a key"). A scripted stand-in plays the provider, so this proves what the app
 * tells the student, not how a real provider behaves. Provider error texts below are the shapes the
 * Gemini API returns.
 */
import assert from 'node:assert/strict'
import { checkAiKey } from '../../electron/services/autofill/key-check'
import type { LlmJsonRequest, LlmJsonResponse } from '../../electron/services/autofill/llm-router'
import type { TestSuite } from './suites'

const KEY = 'AIza' + 'SyD-FakeStudentKey0123456789abcdefg'

const reply = (): LlmJsonResponse => ({ text: 'ok', provider: 'gemini', model: 'stand-in', usedBackup: false })

/** A provider that throws `message` and records every request it was sent */
function failing(message: string): { call: (r: LlmJsonRequest) => Promise<LlmJsonResponse>; calls: LlmJsonRequest[] } {
  const calls: LlmJsonRequest[] = []
  return {
    calls,
    call: async (r) => {
      calls.push(r)
      throw new Error(message)
    }
  }
}

async function verdicts(): Promise<void> {
  // A key the AI answers to is kept, and the student is told it works
  const seen: LlmJsonRequest[] = []
  const ok = await checkAiKey(`  ${KEY}\n`, async (r) => {
    seen.push(r)
    return reply()
  })
  assert.deepEqual({ accepted: ok.accepted, works: ok.works }, { accepted: true, works: true })
  assert.match(ok.message, /^It works\./)
  assert.equal(seen.length, 1, 'one test call')
  assert.equal(seen[0].apiKey, KEY, 'the pasted key is trimmed')
  assert.equal(seen[0].taskRole, undefined, 'a scan role would answer a second key from the first key\'s cache')
  assert.ok(seen[0].maxOutputTokens && seen[0].maxOutputTokens <= 32, 'a tiny reply, so a free key spends almost nothing')

  // The AI refuses the key: not kept, and the message says what to do — without echoing the key
  const refused = failing(`{"error":{"code":400,"message":"API key not valid. Please pass a valid API key. (${KEY})","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}`)
  const r1 = await checkAiKey(KEY, refused.call)
  assert.deepEqual({ accepted: r1.accepted, works: r1.works }, { accepted: false, works: false })
  assert.match(r1.message, /turned that key down/)

  // A free key with no allowance left today is real: kept, and the student is told it is used up
  const dayCap = failing('{"error":{"code":429,"message":"You exceeded your current quota. Quota exceeded for metric: generate_requests_per_model_per_day, limit: 20 requests per day","status":"RESOURCE_EXHAUSTED"}}')
  const r2 = await checkAiKey(KEY, dayCap.call)
  assert.deepEqual({ accepted: r2.accepted, works: r2.works }, { accepted: true, works: false })
  assert.match(r2.message, /allowance for today is used up/)

  // A limit that clears in a minute is not "used up for today": kept, with its own words
  const perMinute = failing('{"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}')
  const r2b = await checkAiKey(KEY, perMinute.call)
  assert.deepEqual({ accepted: r2b.accepted, works: r2b.works }, { accepted: true, works: false })
  assert.match(r2b.message, /slow down\. Try again in a minute/)

  // No internet: not kept, and the message blames the connection
  const r3 = await checkAiKey(KEY, failing('TypeError: fetch failed').call)
  assert.equal(r3.accepted, false)
  assert.match(r3.message, /internet connection/)

  // Anything else: not kept, a plain "did not work"
  const r4 = await checkAiKey(KEY, failing('500 Internal Server Error').call)
  assert.equal(r4.accepted, false)
  assert.match(r4.message, /did not work/)

  // A key never appears in what the student reads
  for (const r of [ok, r1, r2, r2b, r3, r4]) assert.ok(!r.message.includes(KEY.slice(0, 12)), r.message)
}

async function notAKey(): Promise<void> {
  // Something that cannot be a key is refused before any request is spent
  for (const raw of ['', '   ', 'abc', 'my key is here please', `${KEY} ${KEY}`]) {
    const f = failing('should not be called')
    const r = await checkAiKey(raw, f.call)
    assert.equal(r.accepted, false, JSON.stringify(raw))
    assert.match(r.message, /doesn’t look like a key/)
    assert.equal(f.calls.length, 0, `no call for ${JSON.stringify(raw)}`)
  }
}

export const suite: TestSuite = {
  name: 'First-run AI key test (plain verdicts, one tiny call, no key in any message)',
  run: async (c) => {
    c.step?.('verdicts')
    await verdicts()
    c.step?.('not a key')
    await notAKey()
  }
}
