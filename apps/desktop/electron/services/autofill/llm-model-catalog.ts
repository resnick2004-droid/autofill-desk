/**
 * The model names each LLM provider accepts, and the name format each provider uses.
 *
 * Why it exists: a model name is a string the provider must recognise exactly. The dotted OpenRouter
 * spelling of a Claude model is refused by Anthropic's own API, which takes dashes between the numbers.
 * A wrong spelling fails only at runtime, on a paid call. `model-catalog.test.ts` checks every name
 * the router can return and every quoted model name in product code against this list, offline.
 *
 * Add a model here in the same change that first uses it. Names are the provider's API IDs, not
 * the marketing names shown in the app.
 */
import type { LlmProvider } from './llm-router'

export interface ProviderModelCatalog {
  /** Every model ID the product may send to this provider. */
  models: readonly string[]
  /** Each model ID must match this; it encodes the provider's own spelling rules. */
  format: RegExp
}

export const LLM_MODEL_CATALOG: Record<LlmProvider, ProviderModelCatalog> = {
  gemini: {
    models: ['gemini-3.5-flash-lite', 'gemini-3.5-flash'],
    format: /^gemini-\d+(?:\.\d+)?-(?:flash|pro)(?:-lite)?$/
  },
  openrouter: {
    models: [
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.1-terra',
      'openai/gpt-6.2-sol',
      'google/gemini-4-neon'
    ],
    format: /^[a-z0-9-]+\/[a-z0-9]+(?:[.-][a-z0-9]+)+$/
  },
  openai: {
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'],
    format: /^gpt-\d+(?:\.\d+)?-(?:luna|terra|sol)$/
  },
  anthropic: {
    models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    format: /^claude-(?:haiku|sonnet|opus)-\d+-\d+$/
  },
  groq: {
    models: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile'],
    format: /^llama-\d+\.\d+-(?:\d+b-instant|\d+b-versatile)$/
  },
  'hosted-proxy': {
    models: [
      'autofill-cloud/scan',
      'autofill-cloud/vision',
      'autofill-cloud/turbo',
      'autofill-cloud/deliverable',
      'autofill-cloud/deep'
    ],
    format: /^autofill-cloud\/[a-z]+$/
  }
}
