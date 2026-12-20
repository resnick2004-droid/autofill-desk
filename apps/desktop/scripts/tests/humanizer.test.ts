/**
 * Unit tests for the optional multi-pass Humanizer engine
 * (apps/desktop/electron/services/autofill/humanizer.ts) and the collapse safety net the
 * humanize-draft path reuses from draft-refine.ts.
 *
 * The Humanizer is an OPTIONAL post-processing step that only ever runs on the student's own click.
 * These checks lock in the contract the controller + UI depend on:
 *  1. The pass prompt builders carry the chosen strength and the exact text to rewrite.
 *  2. preserveVoice (default true) + academicTone keep the student's voice and register.
 *  3. humanizeText skips very short text (no model call, applied === false).
 *  4. Multi-pass: light runs one pass (naturalize); standard/strong run two (restructure + naturalize).
 *  5. humanizeText returns trimmed rewritten text and applied === true for real answers.
 *  6. The shared collapse guard rejects a rewrite that comes back empty/too short, so a good
 *     draft is never replaced by junk.
 */
import assert from 'assert'
import { humanizeText, humanizerPrompts } from '../../electron/services/autofill/humanizer'
import { guardRefinedWriting } from '../../electron/services/autofill/portal/writing/draft-refine'

const { buildRestructurePrompt, buildNaturalizePrompt } = humanizerPrompts

const LONG_ANSWER =
  'The French Revolution reshaped European politics by dismantling the old absolute monarchy and ' +
  'introducing bold new ideas of citizenship, equality, and inalienable rights that spread far ' +
  'beyond France and influenced reform movements across the entire nineteenth century world.'

/** A callAI stub that counts how many passes ran and always returns a long-enough rewrite. */
function makeStub(reply = 'A clearer, more natural version of the answer.'): {
  callAI: (prompt: string) => Promise<string>
  calls: () => number
} {
  let n = 0
  return {
    callAI: async () => {
      n += 1
      return `  ${reply}  `
    },
    calls: () => n
  }
}

async function run(): Promise<void> {
  // 1. Strength + text are present in each pass prompt.
  assert.ok(buildRestructurePrompt(LONG_ANSWER, 'strong', true).includes('STRONG'), 'restructure prompt names the strength')
  assert.ok(buildRestructurePrompt(LONG_ANSWER, 'strong', true).includes(LONG_ANSWER), 'restructure prompt embeds the text')
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes('STANDARD'), 'naturalize prompt names the strength')
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes(LONG_ANSWER), 'naturalize prompt embeds the text')

  // 2. preserveVoice (default true) keeps the voice; academicTone keeps the register.
  assert.ok(
    buildRestructurePrompt(LONG_ANSWER, 'standard', true).includes('Preserve the original voice'),
    'preserveVoice keeps the original voice'
  )
  assert.ok(
    buildRestructurePrompt(LONG_ANSWER, 'standard', false).includes('adjust style'),
    'preserveVoice:false allows style adjustment'
  )
  assert.ok(
    buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes('academic tone'),
    'academicTone keeps an academic register'
  )

  // 3. Very short text is left alone, with no model call (threshold is 30 chars).
  const shortStub = makeStub()
  const shortResult = await humanizeText('Too short.', shortStub.callAI)
  assert.strictEqual(shortResult.applied, false, 'short text is not humanized')
  assert.strictEqual(shortResult.humanized, 'Too short.', 'short text is returned unchanged')
  assert.strictEqual(shortResult.passesRun, 0, 'short text runs zero passes')
  assert.strictEqual(shortStub.calls(), 0, 'no AI call is made for text under the minimum length')

  // 4a. Standard strength runs BOTH passes (restructure + naturalize) = 2 AI calls.
  const stdStub = makeStub()
  const stdResult = await humanizeText(LONG_ANSWER, stdStub.callAI, { strength: 'standard' })
  assert.strictEqual(stdResult.applied, true, 'a real answer is humanized at standard strength')
  assert.strictEqual(stdResult.passesRun, 2, 'standard strength runs two passes')
  assert.strictEqual(stdStub.calls(), 2, 'standard strength makes two AI calls')

  // 4b. Light strength runs ONLY the naturalize pass = 1 AI call.
  const lightStub = makeStub()
  const lightResult = await humanizeText(LONG_ANSWER, lightStub.callAI, { strength: 'light' })
  assert.strictEqual(lightResult.applied, true, 'a real answer is humanized at light strength')
  assert.strictEqual(lightResult.passesRun, 1, 'light strength runs one pass')
  assert.strictEqual(lightStub.calls(), 1, 'light strength makes one AI call')

  // 5. Output is trimmed and the original is preserved on the result.
  assert.strictEqual(stdResult.strength, 'standard', 'strength is reported back')
  assert.strictEqual(stdResult.humanized, 'A clearer, more natural version of the answer.', 'model output is trimmed')
  assert.strictEqual(stdResult.original, LONG_ANSWER, 'the original is preserved on the result')

  // 6. Collapse guard: an empty/near-empty rewrite is rejected and the original is kept.
  const existing = [{ label: 'Body', text: LONG_ANSWER }]
  const collapsed = guardRefinedWriting(existing, [{ label: 'Body', text: 'ok' }])
  assert.ok(collapsed.rejectedReason, 'a collapsed rewrite is rejected')
  assert.strictEqual(collapsed.written[0].text, LONG_ANSWER, 'the original draft is kept on rejection')

  // A genuine rewrite of similar length is accepted.
  const kept = guardRefinedWriting(existing, [
    { label: 'Body', text: LONG_ANSWER.replace('reshaped', 'changed').replace('dismantling', 'ending') }
  ])
  assert.ok(!kept.rejectedReason, 'a similar-length rewrite is accepted')
  assert.ok(kept.written[0].text.includes('changed'), 'the accepted rewrite is used')

  console.log('PASS: humanizer.test.ts (pass-prompt builders + voice/register + short-skip + multi-pass counts + trim + collapse guard)')
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
