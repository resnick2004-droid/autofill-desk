/**
 * Unit tests for the optional multi-pass Humanizer engine
 * (apps/desktop/electron/services/autofill/humanizer.ts), the per-provider sampling mapping it
 * relies on (llm-sampling.ts), and the collapse safety net the humanize-draft path reuses from
 * draft-refine.ts.
 *
 * The Humanizer is an OPTIONAL post-processing step that only ever runs on the student's own click.
 * These checks lock in the contract the controller + UI depend on:
 *  1. The pass prompt builders carry the chosen strength and the exact text to rewrite.
 *  2. preserveVoice (default true) + academicTone keep the student's voice and register; the
 *     naturalize prompt lists the banned AI phrases.
 *  3. humanizeText skips very short text (no model call, applied === false).
 *  4. Multi-pass: light runs one pass (naturalize); standard/strong run two (restructure + naturalize),
 *     and every call receives the sampling params for its strength.
 *  5. humanizeText returns trimmed rewritten text and applied === true for real answers.
 *  6. The shared collapse guard rejects a rewrite that comes back empty/too short.
 *  7. URLs, citations, bracketed references and quotes are masked before the model sees them and
 *     restored after; a rewrite that drops a placeholder is rejected.
 *  8. Burstiness metrics and the 0.72–1.35 word-count guardrail.
 *  9. One retry (never more) with raised sampling when burstiness is below 0.35.
 * 10. Sampling reaches each provider only as knobs it accepts, clamped; unset keeps temperature 0.
 */
import assert from 'assert'
import {
  humanizeText,
  humanizerInternals,
  humanizerPrompts,
  type AICallParams
} from '../../electron/services/autofill/humanizer'
import {
  anthropicTemperature,
  geminiSamplingConfig,
  openAiSamplingBody,
  proxySamplingPayload
} from '../../electron/services/autofill/llm-sampling'
import { guardRefinedWriting } from '../../electron/services/autofill/portal/writing/draft-refine'

const { buildRestructurePrompt, buildNaturalizePrompt } = humanizerPrompts
const { computeMetrics, maskProtectedContent, restoreProtectedContent, SAMPLING_BY_STRENGTH, BANNED_AI_PHRASES } =
  humanizerInternals

const LONG_ANSWER =
  'The French Revolution reshaped European politics by dismantling the old absolute monarchy and ' +
  'introducing bold new ideas of citizenship, equality, and inalienable rights that spread far ' +
  'beyond France and influenced reform movements across the entire nineteenth century world.'

/** 38 words like LONG_ANSWER, sentence lengths 4/24/6/4 (burstiness ≈ 0.89, no retry). */
const VARIED_REPLY =
  'The revolution changed everything. It tore down the absolute monarchy that had ruled France for ' +
  'centuries, and in its place rose bold ideas about citizenship, equality, and rights. Those ideas ' +
  'traveled far beyond France. Reformers everywhere took notice.'

/** 32 words, four 8-word sentences (burstiness 0, forces the retry). */
const UNIFORM_REPLY =
  'The revolution ended the old absolute French monarchy. It spread new ideas about citizenship and ' +
  'equality. Those ideas moved far beyond the French borders. Reform movements across the century took them up.'

interface Call {
  prompt: string
  params: AICallParams
}

/** A callAI stub that records every (prompt, params) call and answers from `reply`. */
function makeStub(reply: string | ((prompt: string, n: number) => string) = VARIED_REPLY): {
  callAI: (prompt: string, params: AICallParams) => Promise<string>
  calls: Call[]
} {
  const calls: Call[] = []
  return {
    callAI: async (prompt, params) => {
      calls.push({ prompt, params })
      const text = typeof reply === 'function' ? reply(prompt, calls.length) : reply
      return `  ${text}  `
    },
    calls
  }
}

/** Returns the text block the prompt asked the model to rewrite, unchanged. */
function echoText(prompt: string): string {
  const m = prompt.match(/"""\n([\s\S]*?)\n"""/)
  return m ? m[1] : ''
}

async function run(): Promise<void> {
  // 1. Strength + text are present in each pass prompt.
  assert.ok(buildRestructurePrompt(LONG_ANSWER, 'strong', true).includes('STRONG'), 'restructure prompt names the strength')
  assert.ok(buildRestructurePrompt(LONG_ANSWER, 'strong', true).includes(LONG_ANSWER), 'restructure prompt embeds the text')
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes('STANDARD'), 'naturalize prompt names the strength')
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes(LONG_ANSWER), 'naturalize prompt embeds the text')

  // 2. preserveVoice keeps the voice; academicTone keeps the register; banned phrases are listed.
  assert.ok(
    buildRestructurePrompt(LONG_ANSWER, 'standard', true).includes("Preserve the author's existing voice"),
    'preserveVoice keeps the original voice'
  )
  assert.ok(
    buildRestructurePrompt(LONG_ANSWER, 'standard', false).includes('Adjust phrasing freely'),
    'preserveVoice:false allows style adjustment'
  )
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true).includes('college paper'), 'academicTone keeps an academic register')
  assert.ok(buildNaturalizePrompt(LONG_ANSWER, 'standard', true, false).includes('conversational'), 'academicTone:false is conversational')
  const natPrompt = buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true)
  assert.ok(natPrompt.includes('BANNED'), 'naturalize prompt has a banned-phrase rule')
  for (const phrase of BANNED_AI_PHRASES) assert.ok(natPrompt.includes(phrase), `banned phrase listed: ${phrase}`)
  assert.ok(
    buildNaturalizePrompt(LONG_ANSWER, 'standard', true, true, 'SPLIT LONG SENTENCES').includes('SPLIT LONG SENTENCES'),
    'a retry hint is carried into the naturalize prompt'
  )

  // 3. Very short text is left alone, with no model call (threshold is 30 chars).
  const shortStub = makeStub()
  const shortResult = await humanizeText('Too short.', shortStub.callAI)
  assert.strictEqual(shortResult.applied, false, 'short text is not humanized')
  assert.strictEqual(shortResult.humanized, 'Too short.', 'short text is returned unchanged')
  assert.strictEqual(shortResult.passesRun, 0, 'short text runs zero passes')
  assert.strictEqual(shortStub.calls.length, 0, 'no AI call is made for text under the minimum length')

  // 4a. Standard strength runs BOTH passes (restructure + naturalize) = 2 AI calls, standard sampling.
  const stdStub = makeStub()
  const stdResult = await humanizeText(LONG_ANSWER, stdStub.callAI, { strength: 'standard' })
  assert.strictEqual(stdResult.applied, true, 'a real answer is humanized at standard strength')
  assert.strictEqual(stdResult.passesRun, 2, 'standard strength runs two passes')
  assert.strictEqual(stdResult.retriesRun, 0, 'a varied rewrite needs no retry')
  assert.strictEqual(stdStub.calls.length, 2, 'standard strength makes two AI calls')
  for (const c of stdStub.calls) assert.deepStrictEqual(c.params, SAMPLING_BY_STRENGTH.standard, 'standard sampling is sent')

  // 4b. Light strength runs ONLY the naturalize pass = 1 AI call, light sampling.
  const lightStub = makeStub()
  const lightResult = await humanizeText(LONG_ANSWER, lightStub.callAI, { strength: 'light' })
  assert.strictEqual(lightResult.applied, true, 'a real answer is humanized at light strength')
  assert.strictEqual(lightResult.passesRun, 1, 'light strength runs one pass')
  assert.strictEqual(lightStub.calls.length, 1, 'light strength makes one AI call')
  assert.deepStrictEqual(lightStub.calls[0].params, SAMPLING_BY_STRENGTH.light, 'light sampling is sent')

  // 4c. Strength maps to rising sampling.
  assert.ok(
    SAMPLING_BY_STRENGTH.light.temperature < SAMPLING_BY_STRENGTH.standard.temperature &&
      SAMPLING_BY_STRENGTH.standard.temperature < SAMPLING_BY_STRENGTH.strong.temperature,
    'temperature rises light → standard → strong'
  )
  const strongStub = makeStub()
  await humanizeText(LONG_ANSWER, strongStub.callAI, { strength: 'strong' })
  assert.strictEqual(strongStub.calls.length, 2, 'strong strength makes two AI calls')
  assert.deepStrictEqual(strongStub.calls[0].params, SAMPLING_BY_STRENGTH.strong, 'strong sampling is sent')

  // 5. Output is trimmed and the original is preserved on the result.
  assert.strictEqual(stdResult.strength, 'standard', 'strength is reported back')
  assert.strictEqual(stdResult.humanized, VARIED_REPLY, 'model output is trimmed')
  assert.strictEqual(stdResult.original, LONG_ANSWER, 'the original is preserved on the result')

  // 6. Collapse guard: an empty/near-empty rewrite is rejected and the original is kept.
  const existing = [{ label: 'Body', text: LONG_ANSWER }]
  const collapsed = guardRefinedWriting(existing, [{ label: 'Body', text: 'ok' }])
  assert.ok(collapsed.rejectedReason, 'a collapsed rewrite is rejected')
  assert.strictEqual(collapsed.written[0].text, LONG_ANSWER, 'the original draft is kept on rejection')
  const kept = guardRefinedWriting(existing, [
    { label: 'Body', text: LONG_ANSWER.replace('reshaped', 'changed').replace('dismantling', 'ending') }
  ])
  assert.ok(!kept.rejectedReason, 'a similar-length rewrite is accepted')
  assert.ok(kept.written[0].text.includes('changed'), 'the accepted rewrite is used')

  // 7a. Masking: URLs, (Author, year) citations, [n] references and quotes become placeholders.
  const CITED =
    'As Smith argued (Smith, 2020), the reform failed badly [3, 4]. See https://example.edu/paper for the data. ' +
    'The minister called it "a necessary and overdue correction" in a public speech that same year.'
  const { masked, tokens } = maskProtectedContent(CITED)
  const protectedValues = [...tokens.values()]
  for (const value of ['(Smith, 2020)', '[3, 4]', 'https://example.edu/paper', '"a necessary and overdue correction"']) {
    assert.ok(protectedValues.includes(value), `masked: ${value}`)
    assert.ok(!masked.includes(value), `not visible to the model: ${value}`)
  }
  assert.ok(/\[\[KEEP_\d+\]\]/.test(masked), 'placeholders use the [[KEEP_n]] form')
  assert.strictEqual(restoreProtectedContent(masked, tokens), CITED, 'restore is the exact inverse of mask')
  assert.strictEqual(maskProtectedContent(LONG_ANSWER).tokens.size, 0, 'plain prose has nothing to mask')

  // 7b. End to end: the model only sees placeholders, and the result has the originals back.
  const echoStub = makeStub((prompt) => echoText(prompt))
  const cited = await humanizeText(CITED, echoStub.callAI, { strength: 'standard', maxRetries: 0 })
  for (const c of echoStub.calls) {
    assert.ok(!c.prompt.includes('https://example.edu/paper'), 'the URL never reaches the model')
    assert.ok(!c.prompt.includes('(Smith, 2020)'), 'the citation never reaches the model')
  }
  assert.strictEqual(cited.applied, true, 'an echo that keeps every placeholder is accepted')
  assert.strictEqual(cited.humanized, CITED, 'citations, references, URL and quote are restored verbatim')

  // 7c. A rewrite that drops a placeholder is rejected and the original kept.
  const dropStub = makeStub((prompt) => echoText(prompt).replace(/\[\[KEEP_0\]\]/, 'Smith in 2020'))
  const dropped = await humanizeText(CITED, dropStub.callAI, { strength: 'light', maxRetries: 0 })
  assert.strictEqual(dropped.applied, false, 'a rewrite missing a placeholder is not applied')
  assert.strictEqual(dropped.humanized, CITED, 'the original text is kept when a placeholder is dropped')

  // 8a. Burstiness metrics: standard deviation and coefficient of variation of sentence lengths.
  const flat = computeMetrics('a b c d. a b c d.', 'One two three four. Five six seven eight.')
  assert.strictEqual(flat.sentenceCount, 2, 'two sentences counted')
  assert.strictEqual(flat.avgSentenceLength, 4, 'average sentence length')
  assert.strictEqual(flat.sentenceLengthStdDev, 0, 'equal sentences have zero spread')
  assert.strictEqual(flat.burstinessScore, 0, 'equal sentences have zero burstiness')
  const varied = computeMetrics(LONG_ANSWER, VARIED_REPLY)
  assert.strictEqual(varied.sentenceCount, 4, 'four sentences in the varied reply')
  assert.strictEqual(varied.avgSentenceLength, 9.5, 'average of 4/24/6/4')
  assert.strictEqual(varied.sentenceLengthStdDev, 8.41, 'population std dev of 4/24/6/4')
  assert.strictEqual(varied.burstinessScore, 0.89, 'burstiness = std dev / mean')
  assert.strictEqual(varied.wordCountRatio, 1, 'same word count → ratio 1')
  assert.strictEqual(computeMetrics('', '').burstinessScore, 0, 'empty text has zero burstiness, no NaN')

  // 8b. Word-count guardrail: below 0.72 or above 1.35 is rejected.
  const tooShort = makeStub('A clearer, more natural version of the answer.')
  const shortRewrite = await humanizeText(LONG_ANSWER, tooShort.callAI, { strength: 'light', maxRetries: 0 })
  assert.strictEqual(shortRewrite.applied, false, 'a rewrite under 0.72× the words is rejected')
  assert.strictEqual(shortRewrite.humanized, LONG_ANSWER, 'the original is kept when the rewrite is too short')
  const tooLong = makeStub(`${VARIED_REPLY} ${VARIED_REPLY}`)
  const longRewrite = await humanizeText(LONG_ANSWER, tooLong.callAI, { strength: 'light', maxRetries: 0 })
  assert.strictEqual(longRewrite.applied, false, 'a rewrite over 1.35× the words is rejected')
  const { isValidRewrite } = humanizerInternals
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ') + '.'
  const base100 = words(100)
  assert.ok(!isValidRewrite(base100, words(71), new Map()), '0.71 is rejected')
  assert.ok(isValidRewrite(base100, words(72), new Map()), '0.72 is accepted')
  assert.ok(isValidRewrite(base100, words(135), new Map()), '1.35 is accepted')
  assert.ok(!isValidRewrite(base100, words(136), new Map()), '1.36 is rejected')

  // 9a. Low burstiness (< 0.35) triggers exactly one retry with raised sampling.
  const uniformStub = makeStub(UNIFORM_REPLY)
  const uniform = await humanizeText(LONG_ANSWER, uniformStub.callAI, { strength: 'standard' })
  assert.strictEqual(uniformStub.calls.length, 3, 'two passes + one retry')
  assert.strictEqual(uniform.retriesRun, 1, 'one retry ran')
  assert.ok(uniform.metrics.burstinessScore < 0.35, 'still uniform after the retry')
  const retryCall = uniformStub.calls[2]
  assert.ok(retryCall.prompt.includes('too uniform'), 'the retry prompt asks for more varied sentence lengths')
  assert.ok(
    retryCall.params.temperature > SAMPLING_BY_STRENGTH.standard.temperature,
    'the retry raises temperature'
  )
  assert.ok(
    (retryCall.params.presencePenalty ?? 0) > (SAMPLING_BY_STRENGTH.standard.presencePenalty ?? 0),
    'the retry raises presence penalty'
  )

  // 9b. The retry stops after one even when the result is still uniform; a varied retry is kept.
  const fixedStub = makeStub((_p, n) => (n <= 2 ? UNIFORM_REPLY : VARIED_REPLY))
  const fixed = await humanizeText(LONG_ANSWER, fixedStub.callAI, { strength: 'standard' })
  assert.strictEqual(fixedStub.calls.length, 3, 'never more than one retry')
  assert.strictEqual(fixed.humanized, VARIED_REPLY, 'the varied retry replaces the uniform draft')
  assert.strictEqual(fixed.passesRun, 3, 'the accepted retry counts as a pass')
  assert.ok(fixed.metrics.burstinessScore >= 0.35, 'final burstiness clears the bar')

  // 10. Sampling reaches each provider only as knobs it accepts, clamped. Unset keeps temperature 0.
  assert.deepStrictEqual(geminiSamplingConfig(undefined), { temperature: 0 }, 'gemini default is temperature 0')
  assert.deepStrictEqual(openAiSamplingBody('openai', undefined), { temperature: 0 }, 'openai default is temperature 0')
  assert.strictEqual(anthropicTemperature(undefined), 0, 'anthropic default is temperature 0')
  assert.deepStrictEqual(proxySamplingPayload(undefined), {}, 'proxy sends nothing extra by default')
  const strong = SAMPLING_BY_STRENGTH.strong
  assert.deepStrictEqual(geminiSamplingConfig(strong), { temperature: strong.temperature, topP: strong.topP }, 'gemini: temperature + topP only')
  assert.deepStrictEqual(
    openAiSamplingBody('openai', strong),
    { temperature: strong.temperature, top_p: strong.topP, presence_penalty: strong.presencePenalty, frequency_penalty: strong.frequencyPenalty },
    'openai: all four knobs'
  )
  assert.deepStrictEqual(openAiSamplingBody('groq', strong), { temperature: strong.temperature, top_p: strong.topP }, 'groq: no penalties')
  assert.strictEqual(anthropicTemperature(strong), 1, 'anthropic clamps temperature to 1')
  assert.strictEqual(openAiSamplingBody('openai', { temperature: 9 }).temperature, 2, 'openai clamps temperature to 2')

  console.log(
    'PASS: humanizer.test.ts (prompts + banned phrases + short-skip + multi-pass sampling + trim + collapse guard + masking + burstiness + word-count guardrail + single retry + provider sampling)'
  )
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
