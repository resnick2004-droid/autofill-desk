/**
 * What each model costs, per 1M tokens, as the provider's price page stated it on `PRICES_READ_ON`.
 * One table: the cost meter (llm-router `estimateLlmCostUsd`), the usage log and the eval report all
 * read it. Pure: no network, no electron.
 *
 * A model with no row is priced at `UNKNOWN_MODEL_PRICING` and reported as unpriced (`isModelPriced`),
 * never silently as a cheap model: a wrong low price is what made the old meter read 3-6x low.
 */

/** Day the rows below were read off the providers' price pages. Re-read them before trusting a later month. */
export const PRICES_READ_ON = '2026-12-21'

export interface ModelPricingPer1M {
  /** Uncached input tokens ($ / 1M tokens). */
  inputUsd: number
  /** Cached-read input tokens ($ / 1M tokens). */
  cachedReadUsd: number
  /** Cache-write / creation input tokens ($ / 1M tokens). */
  cachedWriteUsd: number
  /** Output tokens including thinking/reasoning ($ / 1M tokens). */
  outputUsd: number
}

interface PriceRow {
  match: RegExp
  /** Rates for a request whose whole prompt is at most `longPrompt.aboveTokens` (or any size when there is no `longPrompt`). */
  pricing: ModelPricingPer1M
  /** Providers bill the WHOLE request at these rates once its prompt passes the threshold. */
  longPrompt?: { aboveTokens: number; pricing: ModelPricingPer1M }
  /** Rates that replace `pricing` for requests made on or after `from` (a published price change). */
  changes?: Array<{ from: string; pricing: ModelPricingPer1M }>
  /** Where the figures came from, for whoever re-reads the page. */
  source: string
  /** True when the figure is a stand-in for a model whose own price was not found. */
  unconfirmed?: boolean
}

const free: ModelPricingPer1M = { inputUsd: 0, cachedReadUsd: 0, cachedWriteUsd: 0, outputUsd: 0 }

export const MODEL_PRICE_ROWS: PriceRow[] = [
  { match: /^mock-solver|^eval-stand-in/, pricing: free, source: 'local stand-in, no provider' },

  // Gemini. Cached reads 0.1x input; no cache-write surcharge (storage is billed per hour, not metered here).
  {
    match: /^gemini-.*flash-lite/,
    pricing: { inputUsd: 0.3, cachedReadUsd: 0.03, cachedWriteUsd: 0.3, outputUsd: 2.5 },
    source: 'ai.google.dev/pricing, Gemini 3.5 Flash-Lite, standard tier'
  },
  {
    match: /^gemini-3\.[67]-flash/,
    pricing: { inputUsd: 0.75, cachedReadUsd: 0.075, cachedWriteUsd: 0.75, outputUsd: 3.75 },
    changes: [{ from: '2027-01-01', pricing: { inputUsd: 1.5, cachedReadUsd: 0.15, cachedWriteUsd: 1.5, outputUsd: 7.5 } }],
    source: 'cloud.google.com/vertex-ai pricing: introductory rate to 2026-12-31; the 2027 rate is the earlier cost study\'s figure, not yet on a price page',
    unconfirmed: true
  },
  {
    match: /^gemini-.*flash/,
    pricing: { inputUsd: 1.5, cachedReadUsd: 0.15, cachedWriteUsd: 1.5, outputUsd: 9.0 },
    source: 'Gemini 3.5 Flash as listed by price aggregators of the Gemini API; Google\'s own page not retrieved'
  },
  {
    match: /^gemini-(?:.*pro|4-neon)/,
    pricing: { inputUsd: 1.25, cachedReadUsd: 0.125, cachedWriteUsd: 1.25, outputUsd: 10.0 },
    source: 'earlier table value; no 2026-12-21 page read',
    unconfirmed: true
  },

  // Groq-hosted open models
  { match: /^llama-3\.1-8b/, pricing: { inputUsd: 0.05, cachedReadUsd: 0.05, cachedWriteUsd: 0.05, outputUsd: 0.08 }, source: 'groq.com/pricing' },
  { match: /^llama-3\.3-70b/, pricing: { inputUsd: 0.59, cachedReadUsd: 0.59, cachedWriteUsd: 0.59, outputUsd: 0.79 }, source: 'groq.com/pricing' },

  // Anthropic. Cache read 0.1x (Haiku, Sonnet 5.5: 0.05x), 5-minute cache write 1.25x.
  {
    match: /^claude-.*haiku/,
    pricing: { inputUsd: 0.1, cachedReadUsd: 0.01, cachedWriteUsd: 0.125, outputUsd: 0.5 },
    longPrompt: { aboveTokens: 100_000, pricing: { inputUsd: 0.5, cachedReadUsd: 0.05, cachedWriteUsd: 0.625, outputUsd: 2.5 } },
    source: 'platform.claude.com pricing, Claude Haiku 5.5; every rate x5 once a prompt passes 100k tokens'
  },
  {
    match: /^claude-.*sonnet/,
    pricing: { inputUsd: 2.0, cachedReadUsd: 0.1, cachedWriteUsd: 2.5, outputUsd: 10.0 },
    source: 'platform.claude.com pricing, Claude Sonnet 5.5 (cache read cut to 0.05x on 2026-10-07)'
  },
  {
    match: /^claude-.*opus/,
    pricing: { inputUsd: 4.0, cachedReadUsd: 0.2, cachedWriteUsd: 5.0, outputUsd: 20.0 },
    source: 'platform.claude.com pricing, Claude Opus 5.5'
  },

  // OpenAI. Cached reads 0.1x on the 6.x line.
  {
    match: /^gpt-6-luna/,
    pricing: { inputUsd: 0.1, cachedReadUsd: 0.01, cachedWriteUsd: 0.1, outputUsd: 0.5 },
    source: 'developers.openai.com pricing, GPT-6 Luna'
  },
  {
    match: /^gpt-6\.1-terra/,
    pricing: { inputUsd: 1.0, cachedReadUsd: 0.05, cachedWriteUsd: 1.0, outputUsd: 5.0 },
    source: 'GPT-6.1 Terra release notes as quoted by one aggregator; OpenAI\'s own page not retrieved',
    unconfirmed: true
  },
  {
    match: /^gpt-6(?:\.2)?-sol/,
    pricing: { inputUsd: 2.0, cachedReadUsd: 0.2, cachedWriteUsd: 2.0, outputUsd: 10.0 },
    longPrompt: { aboveTokens: 272_000, pricing: { inputUsd: 4.0, cachedReadUsd: 0.4, cachedWriteUsd: 5.0, outputUsd: 15.0 } },
    source: 'developers.openai.com pricing, GPT-6 Sol; the 6.2 row has no price in any source found',
    unconfirmed: true
  },

  // AutoFill Cloud logical proxy tiers (when the proxy omits the upstream model id)
  {
    match: /^(?:scan|turbo)$/,
    pricing: { inputUsd: 0.3, cachedReadUsd: 0.03, cachedWriteUsd: 0.3, outputUsd: 2.5 },
    source: 'priced as Flash-Lite, the model the proxy tiers map to',
    unconfirmed: true
  },
  {
    match: /^(?:vision|deliverable|deep)$/,
    pricing: { inputUsd: 2.0, cachedReadUsd: 0.1, cachedWriteUsd: 2.5, outputUsd: 10.0 },
    source: 'priced as Sonnet 5.5, the writer the proxy tiers map to',
    unconfirmed: true
  }
]

/** Used for a model with no row: a mid-priced model, so an unknown id never looks nearly free. */
export const UNKNOWN_MODEL_PRICING: ModelPricingPer1M = { inputUsd: 2.0, cachedReadUsd: 0.2, cachedWriteUsd: 2.0, outputUsd: 10.0 }

/** Google Search grounding: $14 per 1,000 searches after 5,000 free each month. */
export const WEB_SEARCH_USD_PER_QUERY = 0.014
export const WEB_SEARCH_FREE_QUERIES_PER_MONTH = 5_000

function normalizeModel(model: string): string {
  return (model || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:google|openai|anthropic|openrouter|autofill-cloud)\//, '')
    .replace(/(claude-[a-z]+-\d+)\.(\d+)/, '$1-$2')
}

function rowFor(model: string): PriceRow | null {
  const norm = normalizeModel(model)
  return MODEL_PRICE_ROWS.find((r) => r.match.test(norm)) ?? null
}

/** False when the model has no row, so its cost is a guess a report should say so about. */
export function isModelPriced(model: string): boolean {
  return rowFor(model) !== null
}

/**
 * Rates for one request: the long-prompt rates when its prompt passes the model's threshold, and the
 * rates of the latest price change on or before `onDate` (YYYY-MM-DD, default today).
 */
export function getModelPricingPer1M(model: string, promptTokens = 0, onDate: string = new Date().toISOString().slice(0, 10)): ModelPricingPer1M {
  const row = rowFor(model)
  if (!row) return UNKNOWN_MODEL_PRICING
  if (row.longPrompt && promptTokens > row.longPrompt.aboveTokens) return row.longPrompt.pricing
  let rates = row.pricing
  for (const c of [...(row.changes ?? [])].sort((a, b) => a.from.localeCompare(b.from))) {
    if (c.from <= onDate) rates = c.pricing
  }
  return rates
}
