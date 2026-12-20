/**
 * Optional sampling controls for LLM calls that want varied output (the Humanizer).
 *
 * Every deterministic caller (scan, solve, extraction) omits `sampling`, so those paths keep
 * temperature 0 and stable JSON. When a caller does set it, each provider receives only the knobs it
 * accepts, clamped to that provider's range, so a strong setting can never turn into an HTTP 400:
 *  - Gemini: temperature (0–2) + topP. Penalties are left out: several Gemini models reject them.
 *  - OpenAI / OpenRouter: temperature (0–2), top_p, presence_penalty, frequency_penalty.
 *  - Groq: temperature (0–2) + top_p (it does not take the penalties).
 *  - Anthropic: temperature (0–1) only; newer Claude models refuse temperature and top_p together.
 *  - Hosted proxy: the clamped set is forwarded; the proxy applies what its backend supports.
 */

export interface LlmSampling {
  temperature?: number
  topP?: number
  presencePenalty?: number
  frequencyPenalty?: number
}

function clamp(value: number | undefined, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(max, Math.max(min, value))
}

function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>
}

/** Gemini `config` fields. Always includes temperature (0 when unset). */
export function geminiSamplingConfig(s?: LlmSampling): { temperature: number; topP?: number } {
  return {
    temperature: clamp(s?.temperature, 0, 2) ?? 0,
    ...defined({ topP: clamp(s?.topP, 0, 1) })
  }
}

/** OpenAI-compatible body fields. Always includes temperature (0 when unset). */
export function openAiSamplingBody(
  provider: 'openai' | 'openrouter' | 'groq',
  s?: LlmSampling
): Record<string, number> {
  const penalties =
    provider === 'groq'
      ? {}
      : defined({
          presence_penalty: clamp(s?.presencePenalty, -2, 2),
          frequency_penalty: clamp(s?.frequencyPenalty, -2, 2)
        })
  return {
    temperature: clamp(s?.temperature, 0, 2) ?? 0,
    ...defined({ top_p: clamp(s?.topP, 0, 1) }),
    ...penalties
  } as Record<string, number>
}

/** Anthropic body temperature (0 when unset). */
export function anthropicTemperature(s?: LlmSampling): number {
  return clamp(s?.temperature, 0, 1) ?? 0
}

/** Hosted-proxy payload addition; empty when the caller set no sampling. */
export function proxySamplingPayload(s?: LlmSampling): { sampling?: LlmSampling } {
  if (!s) return {}
  const sampling = defined({
    temperature: clamp(s.temperature, 0, 1),
    topP: clamp(s.topP, 0, 1),
    presencePenalty: clamp(s.presencePenalty, -2, 2),
    frequencyPenalty: clamp(s.frequencyPenalty, -2, 2)
  })
  return Object.keys(sampling).length > 0 ? { sampling } : {}
}
