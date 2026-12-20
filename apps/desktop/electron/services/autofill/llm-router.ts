import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai'
import { isMockSolverEnabled, mockGenerateStructuredJson } from './mock-solver'
import {
  computeRateLimitWaitMs,
  DailyQuotaExhaustedError,
  getProviderCooldownRemainingMs,
  isDailyQuotaError,
  isRateLimitError,
  isTransientNetworkError,
  isTransientOverload,
  markModelDailyExhausted,
  modelDailyExhaustedUntil,
  paceRequestForKey,
  parseRetryDelayMs,
  recordProviderRateLimit
} from './rate-limit'
import {
  anthropicTemperature,
  geminiSamplingConfig,
  openAiSamplingBody,
  proxySamplingPayload,
  type LlmSampling
} from './llm-sampling'

/** Why one model call failed (or was skipped), for the run log and the status bar. */
export type LlmAttemptKind = 'daily-cap' | 'rate-limit' | 'busy' | 'network' | 'skipped-daily-cap' | 'other'
export interface LlmAttemptEvent {
  provider: LlmProvider
  model: string
  keyRole: 'primary' | 'backup'
  kind: LlmAttemptKind
  /** Provider's retry hint (s), or for a used-up model the seconds until it resets */
  retryInSec?: number
  detail: string
}

let attemptObserver: ((e: LlmAttemptEvent) => void) | null = null
/** One observer (the controller) sees every failed or skipped model attempt across all call sites. */
export function setLlmAttemptObserver(fn: ((e: LlmAttemptEvent) => void) | null): void {
  attemptObserver = fn
}
function reportAttempt(e: LlmAttemptEvent): void {
  try {
    attemptObserver?.(e)
  } catch {
    // observers never break a call
  }
}

/** Telemetry snapshot emitted once per completed routed LLM call for cost/cache metering. */
export interface LlmUsageEvent {
  provider: LlmProvider
  model: string
  tier: EngineTier
  taskRole?: LlmTaskRole
  usedBackup: boolean
  /** Wall-clock duration of the routed call in milliseconds. */
  latencyMs: number
  usage: LlmUsageStats
  /** Estimated USD saved compared to billing `cachedReadTokens` at uncached input rates. */
  estimatedCacheSavingsUsd: number
}

let usageObserver: ((e: LlmUsageEvent) => void) | null = null
/** One observer (e.g. D-1 benchmarks or usage caps) sees every completed model call with tokens, cache savings, and USD cost. */
export function setLlmUsageObserver(fn: ((e: LlmUsageEvent) => void) | null): void {
  usageObserver = fn
}
function reportUsage(e: LlmUsageEvent): void {
  try {
    usageObserver?.(e)
  } catch {
    // observers never break a call
  }
}

export function classifyLlmError(err: unknown): LlmAttemptKind {
  if (isDailyQuotaError(err)) return 'daily-cap'
  if (isRateLimitError(err)) return 'rate-limit'
  if (isTransientNetworkError(err)) return 'network'
  if (isTransientOverload(err)) return 'busy'
  return 'other'
}

/** Short, secret-free description of a provider error (status + first words of the message). */
function errorDetail(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const code = raw.match(/"code"\s*:\s*(\d{3})/)?.[1] || raw.match(/\b(4\d\d|5\d\d)\b/)?.[1] || ''
  const msg = (raw.match(/"message"\s*:\s*"([^"]{0,120})/)?.[1] || raw).replace(
    /(?:AIza[0-9A-Za-z_-]+|gsk_[0-9A-Za-z_-]+|afd_(?:live|test)_[0-9A-Za-z_-]+|sk-(?:or-|ant-)?[0-9A-Za-z_-]+)/g,
    '[key]'
  )
  return `${code ? `${code} ` : ''}${msg.replace(/\s+/g, ' ').slice(0, 110)}`
}

export type LlmProvider = 'gemini' | 'openrouter' | 'openai' | 'anthropic' | 'groq' | 'hosted-proxy'
export type EngineTier = 'turbo' | 'deep'
export type LlmTaskRole = 'scan' | 'vision' | 'solve-turbo' | 'solve-deep' | 'deliverable'

export interface LlmInlineImage {
  mimeType: string
  dataBase64: string
  caption?: string
}

export interface LlmUsageStats {
  /** Total input tokens across the request (includes `cachedReadTokens` and `cachedWriteTokens`, normalized across providers). */
  promptTokens: number
  completionTokens: number
  /** Input tokens served from a provider prompt cache (discounted). */
  cachedReadTokens?: number
  /** Input tokens written into a provider prompt cache (e.g. Anthropic ephemeral cache creation). */
  cachedWriteTokens?: number
  /** Estimated USD cost for this call computed via `estimateLlmCostUsd`. */
  estimatedCostUsd?: number
}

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

const DEFAULT_MODEL_PRICING: ModelPricingPer1M = {
  inputUsd: 1.5,
  cachedReadUsd: 0.3,
  cachedWriteUsd: 1.5,
  outputUsd: 6.0
}

/**
 * Documented per-1M-token USD pricing table (uncached input, cached read, cached write, output),
 * matched most-specific first after stripping any `provider/` namespace prefix.
 * - Anthropic: cached reads billed at 0.10x input (90% off), ephemeral cache writes at 1.25x input.
 * - Gemini: implicit/explicit cached reads billed at 0.10x input, no cache-write surcharge.
 * - OpenAI: automatic prefix cached reads billed at 0.25x input, no cache-write surcharge.
 * - OpenRouter: passes through underlying model pricing + provider cache discounts.
 */
const MODEL_PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricingPer1M }> = [
  // Local deterministic $0 mock solver
  { match: /^mock-solver/, pricing: { inputUsd: 0, cachedReadUsd: 0, cachedWriteUsd: 0, outputUsd: 0 } },

  // Gemini tiers (Flash-Lite, Flash, Pro / Neon)
  { match: /^gemini-.*flash-lite/, pricing: { inputUsd: 0.1, cachedReadUsd: 0.01, cachedWriteUsd: 0.1, outputUsd: 0.4 } },
  { match: /^gemini-.*flash/, pricing: { inputUsd: 0.3, cachedReadUsd: 0.03, cachedWriteUsd: 0.3, outputUsd: 2.5 } },
  { match: /^gemini-(?:.*pro|4-neon)/, pricing: { inputUsd: 1.25, cachedReadUsd: 0.125, cachedWriteUsd: 1.25, outputUsd: 10.0 } },
  { match: /^llama-3\.1-8b/, pricing: { inputUsd: 0.05, cachedReadUsd: 0.05, cachedWriteUsd: 0.05, outputUsd: 0.08 } },
  { match: /^llama-3\.3-70b/, pricing: { inputUsd: 0.59, cachedReadUsd: 0.59, cachedWriteUsd: 0.59, outputUsd: 0.79 } },

  // Anthropic Claude tiers (Haiku, Sonnet, Opus)
  { match: /^claude-.*haiku/, pricing: { inputUsd: 1.0, cachedReadUsd: 0.1, cachedWriteUsd: 1.25, outputUsd: 5.0 } },
  { match: /^claude-.*sonnet/, pricing: { inputUsd: 3.0, cachedReadUsd: 0.3, cachedWriteUsd: 3.75, outputUsd: 15.0 } },
  { match: /^claude-.*opus/, pricing: { inputUsd: 5.0, cachedReadUsd: 0.5, cachedWriteUsd: 6.25, outputUsd: 25.0 } },

  // OpenAI tiers (Luna / mini / nano, Terra / mid, Sol / frontier / o-series)
  { match: /^(?:gpt-6-luna|gpt-5-nano|gpt-4\.1-nano|gpt-4o-mini)/, pricing: { inputUsd: 0.15, cachedReadUsd: 0.0375, cachedWriteUsd: 0.15, outputUsd: 0.6 } },
  { match: /^(?:gpt-6\.1-terra|gpt-5-mini|gpt-4\.1-mini|o4-mini|o3-mini)/, pricing: { inputUsd: 1.0, cachedReadUsd: 0.25, cachedWriteUsd: 1.0, outputUsd: 4.0 } },
  { match: /^(?:gpt-6\.2-sol|gpt-5|gpt-4\.1|gpt-4o|o3|o1)/, pricing: { inputUsd: 2.5, cachedReadUsd: 0.625, cachedWriteUsd: 2.5, outputUsd: 10.0 } },

  // AutoFill Cloud logical proxy tiers (used when proxy omits an underlying upstream model ID)
  { match: /^(?:scan|turbo)$/, pricing: { inputUsd: 0.3, cachedReadUsd: 0.03, cachedWriteUsd: 0.3, outputUsd: 2.5 } },
  { match: /^(?:vision|deliverable|deep)$/, pricing: { inputUsd: 2.5, cachedReadUsd: 0.25, cachedWriteUsd: 2.5, outputUsd: 10.0 } }
]

/** Looks up per-1M-token USD pricing for a direct, OpenRouter-prefixed, or hosted-proxy model ID. */
export function getModelPricingPer1M(model: string): ModelPricingPer1M {
  const norm = (model || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:google|openai|anthropic|openrouter|autofill-cloud)\//, '')
  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match.test(norm)) return rule.pricing
  }
  return DEFAULT_MODEL_PRICING
}

/**
 * Estimates USD cost for one LLM call from its model ID and normalized `LlmUsageStats`
 * (where `promptTokens` is total input tokens including `cachedReadTokens` and `cachedWriteTokens`).
 * Rounded to microdollars ($0.000001).
 */
export function estimateLlmCostUsd(model: string, usage?: LlmUsageStats): number {
  if (!usage) return 0
  const pricing = getModelPricingPer1M(model)
  const promptTokens = Math.max(0, Number(usage.promptTokens || 0) || 0)
  const completionTokens = Math.max(0, Number(usage.completionTokens || 0) || 0)
  const cachedReadTokens = Math.max(0, Number(usage.cachedReadTokens || 0) || 0)
  const cachedWriteTokens = Math.max(0, Number(usage.cachedWriteTokens || 0) || 0)
  const uncachedInputTokens = Math.max(0, promptTokens - cachedReadTokens - cachedWriteTokens)
  const usd =
    (uncachedInputTokens * pricing.inputUsd +
      cachedReadTokens * pricing.cachedReadUsd +
      cachedWriteTokens * pricing.cachedWriteUsd +
      completionTokens * pricing.outputUsd) /
    1_000_000
  return Math.round(usd * 1_000_000) / 1_000_000
}

function estimateCacheSavingsUsd(model: string, usage?: LlmUsageStats): number {
  if (!usage || !usage.cachedReadTokens || usage.cachedReadTokens <= 0) return 0
  const pricing = getModelPricingPer1M(model)
  const perTokenSaving = Math.max(0, pricing.inputUsd - pricing.cachedReadUsd)
  const usd = (usage.cachedReadTokens * perTokenSaving) / 1_000_000
  return Math.round(usd * 1_000_000) / 1_000_000
}

function finalizeUsage(model: string, raw: LlmUsageStats): LlmUsageStats {
  const estimatedCostUsd =
    typeof raw.estimatedCostUsd === 'number' && Number.isFinite(raw.estimatedCostUsd)
      ? raw.estimatedCostUsd
      : estimateLlmCostUsd(model, raw)
  return {
    ...raw,
    estimatedCostUsd
  }
}

export interface LlmJsonRequest {
  apiKey: string
  /** Single backup key OR newline/comma-separated failover keys (automatically split into an ordered key pool). */
  backupApiKey?: string
  /** Optional explicit ordered array of failover keys (merged with `backupApiKey`). */
  backupApiKeys?: readonly string[]
  tier: EngineTier
  /** Task-aware routing role so cheap fast models scan portals while frontier models solve STEM/vision */
  taskRole?: LlmTaskRole
  /** Explicit Gemini model override when provider === 'gemini' */
  geminiModelOverride?: string
  /** Explicit provider model ID override (used by A/B replay benchmarks) */
  explicitModelOverride?: string
  systemInstruction: string
  /** Optional static course/document context placed for provider prompt caching ahead of dynamic promptText. */
  cacheableContext?: string
  promptText: string
  images?: LlmInlineImage[]
  geminiSchema?: Schema
  thinkingLevel?: 'LOW' | 'MEDIUM'
  maxOutputTokens?: number
  signal: AbortSignal
  /** Optional hosted AutoFill Cloud proxy endpoint URL (defaults to AUTOFILL_PROXY_URL env var). */
  proxyEndpoint?: string
  /** Optional base URL override for local tests */
  endpointOverride?: Partial<Record<LlmProvider, string>>
  onFailover?: (from: LlmProvider, to: LlmProvider, reason: string) => void
  /**
   * Gemini only: let the model run Google searches (built-in search tool). The reply is plain text
   * (no JSON schema) and `webSources` lists the pages it actually retrieved. Other providers
   * ignore it and return no `webSources`, so callers must treat a missing list as "no research".
   */
  webSearch?: boolean
  /**
   * Optional sampling for varied-output tasks (the Humanizer). Omit for deterministic work: unset
   * keeps temperature 0. Each provider gets only the knobs it accepts (see llm-sampling.ts).
   */
  sampling?: LlmSampling
}

/** A page Google Search returned to the model (uri is Google's redirect link to the page). */
export interface LlmWebSource {
  uri: string
  title: string
}

export interface LlmJsonResponse {
  text: string
  provider: LlmProvider
  model: string
  finishReason?: string
  usedBackup: boolean
  usage?: LlmUsageStats
  /** Pages retrieved by the search tool (only when `webSearch` was set and the provider is Gemini). */
  webSources?: LlmWebSource[]
  /** The search queries the model ran. */
  searchQueries?: string[]
}

/**
 * Automatically detects the AI provider from the API key prefix so the user never has to
 * configure provider dropdowns or raw model strings.
 */
export function detectProviderFromKey(apiKey: string): LlmProvider {
  const k = (apiKey || '').trim()
  if (/^afd_(?:live|test)_/i.test(k)) return 'hosted-proxy'
  if (/^gsk_/i.test(k)) return 'groq'
  if (/^sk-or-/i.test(k)) return 'openrouter'
  if (/^sk-ant-/i.test(k)) return 'anthropic'
  if (/^sk-/i.test(k)) return 'openai'
  return 'gemini'
}

export function providerDisplayName(provider: LlmProvider): string {
  switch (provider) {
    case 'gemini':
      return 'Gemini'
    case 'openrouter':
      return 'OpenRouter'
    case 'openai':
      return 'OpenAI'
    case 'anthropic':
      return 'Claude'
    case 'groq':
      return 'Groq'
    case 'hosted-proxy':
      return 'AutoFill Cloud'
  }
}

/**
 * Optional env-var frontier model overrides for D-1 quality benchmarks without editing code.
 * Supported forms (checked most-specific first):
 * - `AUTOFILL_MODEL_<PROVIDER>_DELIVERABLE` / `_SCAN` / `_VISION` / `_SOLVE_DEEP` / `_SOLVE_TURBO`
 * - `AUTOFILL_MODEL_<PROVIDER>_DEEP` / `AUTOFILL_MODEL_<PROVIDER>_TURBO`
 * where `<PROVIDER>` is `GEMINI`, `OPENAI`, `ANTHROPIC`, `OPENROUTER`, or `HOSTED_PROXY`.
 */
function resolveEnvModelOverride(
  provider: LlmProvider,
  tier: EngineTier,
  role: LlmTaskRole
): string | undefined {
  const env = typeof process !== 'undefined' ? process.env : undefined
  if (!env) return undefined
  const providerKey = provider === 'hosted-proxy' ? 'HOSTED_PROXY' : provider.toUpperCase()
  const tierSuffix = tier === 'deep' ? 'DEEP' : 'TURBO'
  const candidates: string[] = []
  switch (role) {
    case 'deliverable':
      candidates.push(`AUTOFILL_MODEL_${providerKey}_DELIVERABLE`, `AUTOFILL_MODEL_${providerKey}_${tierSuffix}`)
      break
    case 'solve-deep':
      candidates.push(`AUTOFILL_MODEL_${providerKey}_SOLVE_DEEP`, `AUTOFILL_MODEL_${providerKey}_DEEP`)
      break
    case 'solve-turbo':
      candidates.push(`AUTOFILL_MODEL_${providerKey}_SOLVE_TURBO`, `AUTOFILL_MODEL_${providerKey}_TURBO`)
      break
    case 'scan':
      candidates.push(`AUTOFILL_MODEL_${providerKey}_SCAN`, `AUTOFILL_MODEL_${providerKey}_${tierSuffix}`)
      break
    case 'vision':
      candidates.push(`AUTOFILL_MODEL_${providerKey}_VISION`, `AUTOFILL_MODEL_${providerKey}_${tierSuffix}`)
      break
  }
  for (const name of candidates) {
    const val = env[name]?.trim()
    if (val) return val
  }
  return undefined
}

/**
 * Late-2026 Pareto-optimal model map by provider + task role:
 * - scan:        ultra-fast cheap link/DOM triage (~$0.10/$0.50 per 1M)
 * - vision:      UI/screen/form visual specialist ($1/$5)
 * - solve-turbo: fast high-accuracy homework solver ($1/$5 to $2/$10)
 * - solve-deep:  frontier STEM + dense chart reasoning ($3/$15 to $4/$20)
 * - deliverable: natural prose, slide decks, teleprompter scripts ($2/$10)
 */
export function resolveModelForProvider(
  provider: LlmProvider,
  tier: EngineTier,
  geminiOverride?: string,
  taskRole?: LlmTaskRole,
  explicitOverride?: string
): string {
  if (explicitOverride && explicitOverride.trim()) return explicitOverride.trim()
  const role: LlmTaskRole = taskRole ?? (tier === 'deep' ? 'solve-deep' : 'solve-turbo')
  const envOverride = resolveEnvModelOverride(provider, tier, role)
  if (envOverride) return envOverride

  switch (provider) {
    case 'gemini':
      if (geminiOverride && geminiOverride.trim()) return geminiOverride.trim()
      if (role === 'scan' || role === 'solve-turbo') return 'gemini-3.5-flash-lite'
      return 'gemini-3.5-flash'
    case 'openrouter':
      switch (role) {
        case 'scan':
          return 'anthropic/claude-haiku-5.5'
        case 'vision':
        case 'solve-turbo':
          return 'openai/gpt-6.1-terra'
        case 'deliverable':
          return 'anthropic/claude-sonnet-5.5'
        case 'solve-deep':
          return 'google/gemini-4-neon'
      }
      return 'openai/gpt-6.2-sol'
    case 'openai':
      switch (role) {
        case 'scan':
          return 'gpt-6-luna'
        case 'vision':
        case 'solve-turbo':
          return 'gpt-6.1-terra'
        case 'deliverable':
        case 'solve-deep':
          return 'gpt-6.2-sol'
      }
      return 'gpt-6.2-sol'
    case 'anthropic':
      switch (role) {
        case 'scan':
          return 'claude-haiku-5-5'
        case 'vision':
        case 'solve-turbo':
        case 'deliverable':
          return 'claude-sonnet-5-5'
        case 'solve-deep':
          return 'claude-opus-5-5'
      }
      return 'claude-sonnet-5-5'
    case 'groq':
      if (role === 'scan') return 'llama-3.1-8b-instant'
      return 'llama-3.3-70b-versatile'
    case 'hosted-proxy':
      switch (role) {
        case 'scan':
          return 'autofill-cloud/scan'
        case 'vision':
          return 'autofill-cloud/vision'
        case 'solve-turbo':
          return 'autofill-cloud/turbo'
        case 'deliverable':
          return 'autofill-cloud/deliverable'
        case 'solve-deep':
          return 'autofill-cloud/deep'
      }
      return 'autofill-cloud/turbo'
  }
}

const GEMINI_TIMEOUT_FAST_MS = 60_000
const GEMINI_TIMEOUT_DEEP_MS = 120_000

async function callGemini(req: LlmJsonRequest, apiKey: string, model: string): Promise<LlmJsonResponse> {
  const baseUrl = req.endpointOverride?.gemini
  const client = new GoogleGenAI(baseUrl ? { apiKey, httpOptions: { baseUrl } } : { apiKey })
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = []
  if (req.cacheableContext && req.cacheableContext.trim()) {
    // Deterministic leading static prefix maximizes Gemini implicit context caching hits.
    parts.push({ text: req.cacheableContext })
  }
  for (const img of req.images ?? []) {
    if (img.caption) parts.push({ text: img.caption })
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } })
  }
  parts.push({ text: req.promptText })

  const level = req.thinkingLevel === 'MEDIUM' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW
  const timeoutMs =
    req.tier === 'deep' || req.taskRole === 'deliverable' || req.taskRole === 'solve-deep'
      ? GEMINI_TIMEOUT_DEEP_MS
      : GEMINI_TIMEOUT_FAST_MS
  const timeoutCtl = new AbortController()
  const timeoutId = setTimeout(() => timeoutCtl.abort(new Error(`Gemini request timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
  const combinedSignal = AbortSignal.any([req.signal, timeoutCtl.signal])
  let response: Awaited<ReturnType<typeof client.models.generateContent>>
  try {
    response = await client.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config: {
        systemInstruction: req.systemInstruction,
        ...geminiSamplingConfig(req.sampling),
        maxOutputTokens: req.maxOutputTokens ?? 16384,
        ...(req.webSearch
          ? { tools: [{ googleSearch: {} }] }
          : {
              responseMimeType: 'application/json',
              ...(req.geminiSchema ? { responseSchema: req.geminiSchema } : {})
            }),
        ...(/gemini-(?:[3-9]|\d{2,})/.test(model) || /-latest$/.test(model)
          ? { thinkingConfig: { thinkingLevel: level } }
          : {}),
        abortSignal: combinedSignal
      }
    })
  } catch (err) {
    if (timeoutCtl.signal.aborted && !req.signal.aborted) {
      throw new Error(`HTTP 504 timeout: Gemini did not respond within ${Math.round(timeoutMs / 1000)}s`)
    }
    throw err
  } finally {
    clearTimeout(timeoutId)
  }

  const text = response.text || ''
  const finishReason = String(response.candidates?.[0]?.finishReason || '')
  if (!text) {
    throw new Error(`Solver returned no response${finishReason ? ` (${finishReason})` : ''}`)
  }
  const meta = response.usageMetadata
  const hasCachedContent = meta?.cachedContentTokenCount !== undefined
  const usage: LlmUsageStats | undefined = meta
    ? finalizeUsage(model, {
        promptTokens: Number(meta.promptTokenCount || 0),
        completionTokens: Number(meta.candidatesTokenCount || 0) + Number(meta.thoughtsTokenCount || 0),
        ...(hasCachedContent ? { cachedReadTokens: Number(meta.cachedContentTokenCount || 0) } : {})
      })
    : undefined
  if (!req.webSearch) return { text, provider: 'gemini', model, finishReason, usedBackup: false, usage }
  const grounding = response.candidates?.[0]?.groundingMetadata
  const webSources: LlmWebSource[] = []
  for (const chunk of grounding?.groundingChunks ?? []) {
    const uri = String(chunk.web?.uri || '').trim()
    if (uri && !webSources.some((s) => s.uri === uri)) webSources.push({ uri, title: String(chunk.web?.title || '').trim() })
  }
  const searchQueries = (grounding?.webSearchQueries ?? []).map((q) => String(q)).filter(Boolean)
  return { text, provider: 'gemini', model, finishReason, usedBackup: false, usage, webSources, searchQueries }
}

async function callOpenAiCompatible(
  req: LlmJsonRequest,
  provider: 'openai' | 'openrouter' | 'groq',
  apiKey: string,
  model: string
): Promise<LlmJsonResponse> {
  const defaultUrl =
    provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions'
  const url = req.endpointOverride?.[provider] || defaultUrl

  const hasCacheable = Boolean(req.cacheableContext && req.cacheableContext.trim())
  const isOpenRouterAnthropic =
    provider === 'openrouter' && /(?:^anthropic\/|\bclaude\b)/i.test(model)

  const userContent: Array<
    | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
    | { type: 'image_url'; image_url: { url: string } }
  > = []
  if (hasCacheable) {
    // Deterministic leading static prefix maximizes OpenAI automatic prefix caching;
    // OpenRouter Anthropic models require an explicit ephemeral cache_control breakpoint.
    userContent.push({
      type: 'text',
      text: req.cacheableContext!,
      ...(isOpenRouterAnthropic ? { cache_control: { type: 'ephemeral' as const } } : {})
    })
  }
  for (const img of req.images ?? []) {
    if (img.caption) userContent.push({ type: 'text', text: img.caption })
    userContent.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` }
    })
  }
  userContent.push({ type: 'text', text: req.promptText })

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  }
  if (provider === 'openrouter') {
    headers['X-Title'] = 'AutoFill Desk'
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal: req.signal,
    body: JSON.stringify({
      model,
      ...openAiSamplingBody(provider, req.sampling),
      max_tokens: Math.min(req.maxOutputTokens ?? 8192, 16384),
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `${req.systemInstruction}\n\nRespond with valid JSON ONLY.` },
        { role: 'user', content: userContent }
      ]
    })
  })

  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`${providerDisplayName(provider)} HTTP ${res.status}: ${rawText.slice(0, 300)}`)
  }
  const json = JSON.parse(rawText) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      prompt_tokens_details?: {
        cached_tokens?: number
        cache_write_tokens?: number
      }
    }
  }
  const content = json.choices?.[0]?.message?.content || ''
  if (!content) {
    throw new Error(`${providerDisplayName(provider)} returned an empty response`)
  }
  const cachedReadRaw = json.usage?.prompt_tokens_details?.cached_tokens
  const cachedWriteRaw = json.usage?.prompt_tokens_details?.cache_write_tokens
  const usage: LlmUsageStats | undefined = json.usage
    ? finalizeUsage(model, {
        promptTokens: Number(json.usage.prompt_tokens || 0),
        completionTokens: Number(json.usage.completion_tokens || 0),
        ...(cachedReadRaw !== undefined ? { cachedReadTokens: Number(cachedReadRaw || 0) } : {}),
        ...(cachedWriteRaw !== undefined ? { cachedWriteTokens: Number(cachedWriteRaw || 0) } : {})
      })
    : undefined
  return {
    text: content,
    provider,
    model,
    finishReason: json.choices?.[0]?.finish_reason,
    usedBackup: false,
    usage
  }
}

async function callAnthropic(
  req: LlmJsonRequest,
  apiKey: string,
  model: string
): Promise<LlmJsonResponse> {
  const url = req.endpointOverride?.anthropic || 'https://api.anthropic.com/v1/messages'
  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  > = []
  for (const img of req.images ?? []) {
    if (img.caption) content.push({ type: 'text', text: img.caption })
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 }
    })
  }
  content.push({ type: 'text', text: req.promptText })

  const systemText = `${req.systemInstruction}\n\nRespond with a single valid JSON object ONLY (no prose or markdown fences).`
  const hasCacheable = Boolean(req.cacheableContext && req.cacheableContext.trim())
  const systemPayload = hasCacheable
    ? [
        { type: 'text' as const, text: systemText },
        { type: 'text' as const, text: req.cacheableContext!, cache_control: { type: 'ephemeral' as const } }
      ]
    : systemText

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    signal: req.signal,
    body: JSON.stringify({
      model,
      max_tokens: Math.min(req.maxOutputTokens ?? 8192, 8192),
      temperature: anthropicTemperature(req.sampling),
      system: systemPayload,
      messages: [{ role: 'user', content }]
    })
  })

  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`Claude HTTP ${res.status}: ${rawText.slice(0, 300)}`)
  }
  const json = JSON.parse(rawText) as {
    content?: Array<{ type?: string; text?: string }>
    stop_reason?: string
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
    }
  }
  const text = (json.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
  if (!text) {
    throw new Error('Claude returned an empty response')
  }
  const hasCacheRead = json.usage?.cache_read_input_tokens !== undefined
  const hasCacheWrite = json.usage?.cache_creation_input_tokens !== undefined
  const uncachedInput = Number(json.usage?.input_tokens || 0)
  const cachedReadTokens = Number(json.usage?.cache_read_input_tokens || 0)
  const cachedWriteTokens = Number(json.usage?.cache_creation_input_tokens || 0)
  const usage: LlmUsageStats | undefined = json.usage
    ? finalizeUsage(model, {
        // Normalize promptTokens to total input tokens (uncached + cache read + cache write)
        // so usage accounting matches OpenAI, OpenRouter, and Gemini semantics.
        promptTokens: uncachedInput + cachedReadTokens + cachedWriteTokens,
        completionTokens: Number(json.usage.output_tokens || 0),
        ...(hasCacheRead ? { cachedReadTokens } : {}),
        ...(hasCacheWrite ? { cachedWriteTokens } : {})
      })
    : undefined
  return {
    text,
    provider: 'anthropic',
    model,
    finishReason: json.stop_reason,
    usedBackup: false,
    usage
  }
}

const DEFAULT_HOSTED_PROXY_URL = 'https://api.autofilldesk.com/v1/llm/structured'

async function callHostedProxy(
  req: LlmJsonRequest,
  apiKey: string,
  model: string
): Promise<LlmJsonResponse> {
  const url =
    req.endpointOverride?.['hosted-proxy'] ||
    req.proxyEndpoint?.trim() ||
    (typeof process !== 'undefined' ? process.env.AUTOFILL_PROXY_URL?.trim() : undefined) ||
    DEFAULT_HOSTED_PROXY_URL

  const payload: Record<string, unknown> = {
    tier: req.tier,
    ...(req.taskRole ? { taskRole: req.taskRole } : {}),
    systemInstruction: req.systemInstruction,
    ...(req.cacheableContext && req.cacheableContext.trim()
      ? { cacheableContext: req.cacheableContext }
      : {}),
    promptText: req.promptText,
    ...(req.images && req.images.length > 0 ? { images: req.images } : {}),
    ...(req.thinkingLevel ? { thinkingLevel: req.thinkingLevel } : {}),
    maxOutputTokens: req.maxOutputTokens ?? 16384,
    ...proxySamplingPayload(req.sampling)
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    signal: req.signal,
    body: JSON.stringify(payload)
  })

  const rawText = await res.text()
  if (!res.ok) {
    const retryAfter = res.headers.get('retry-after')
    const retrySuffix =
      retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter.trim())
        ? ` (retry after ${retryAfter.trim()}s)`
        : ''
    throw new Error(`AutoFill Cloud HTTP ${res.status}${retrySuffix}: ${rawText.slice(0, 300)}`)
  }
  const json = JSON.parse(rawText) as {
    text?: string
    model?: string
    finishReason?: string
    usage?: {
      promptTokens?: number
      completionTokens?: number
      cachedReadTokens?: number
      cachedWriteTokens?: number
      estimatedCostUsd?: number
      prompt_tokens?: number
      completion_tokens?: number
      cached_read_tokens?: number
      cached_write_tokens?: number
    }
    webSources?: LlmWebSource[]
    searchQueries?: string[]
  }
  const text = typeof json.text === 'string' ? json.text : ''
  if (!text) {
    throw new Error('AutoFill Cloud returned an empty response')
  }
  const resolvedModel = (typeof json.model === 'string' && json.model.trim()) || model
  const rawUsage = json.usage
  const hasCachedRead =
    rawUsage?.cachedReadTokens !== undefined || rawUsage?.cached_read_tokens !== undefined
  const hasCachedWrite =
    rawUsage?.cachedWriteTokens !== undefined || rawUsage?.cached_write_tokens !== undefined
  const usage: LlmUsageStats | undefined = rawUsage
    ? finalizeUsage(resolvedModel, {
        promptTokens: Number(rawUsage.promptTokens ?? rawUsage.prompt_tokens ?? 0),
        completionTokens: Number(rawUsage.completionTokens ?? rawUsage.completion_tokens ?? 0),
        ...(hasCachedRead
          ? { cachedReadTokens: Number(rawUsage.cachedReadTokens ?? rawUsage.cached_read_tokens ?? 0) }
          : {}),
        ...(hasCachedWrite
          ? { cachedWriteTokens: Number(rawUsage.cachedWriteTokens ?? rawUsage.cached_write_tokens ?? 0) }
          : {}),
        ...(typeof rawUsage.estimatedCostUsd === 'number' && Number.isFinite(rawUsage.estimatedCostUsd)
          ? { estimatedCostUsd: rawUsage.estimatedCostUsd }
          : {})
      })
    : undefined

  return {
    text,
    provider: 'hosted-proxy',
    model: resolvedModel,
    finishReason: json.finishReason,
    usedBackup: false,
    usage,
    ...(Array.isArray(json.webSources) ? { webSources: json.webSources } : {}),
    ...(Array.isArray(json.searchQueries) ? { searchQueries: json.searchQueries } : {})
  }
}

async function dispatchSingleProvider(
  req: LlmJsonRequest,
  apiKey: string,
  useOverrides: boolean,
  keyRole: 'primary' | 'backup' = useOverrides ? 'primary' : 'backup'
): Promise<LlmJsonResponse> {
  const provider = detectProviderFromKey(apiKey)
  const model = resolveModelForProvider(
    provider,
    req.tier,
    useOverrides ? req.geminiModelOverride : undefined,
    req.taskRole,
    useOverrides ? req.explicitModelOverride : undefined
  )
  if (provider === 'gemini') {
    // Gemini enforces separate per-model RPM/RPD quotas: if the primary Gemini model hits 429/503/404,
    // rotate seamlessly across flash / flash-lite on the same key before burning cooldown or failing!
    const candidates =
      useOverrides && req.explicitModelOverride
        ? [model]
        : [model, 'gemini-3.5-flash', 'gemini-3.5-flash-lite'].filter(
            (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
          )
    let lastErr: unknown
    let earliestReset = 0
    for (let i = 0; i < candidates.length; i++) {
      if (req.signal.aborted) throw new Error('Aborted')
      const usedUpUntil = modelDailyExhaustedUntil(provider, apiKey, candidates[i])
      if (usedUpUntil) {
        // Already used up today: skip without spending a request.
        earliestReset = earliestReset ? Math.min(earliestReset, usedUpUntil) : usedUpUntil
        reportAttempt({
          provider,
          model: candidates[i],
          keyRole,
          kind: 'skipped-daily-cap',
          retryInSec: Math.round((usedUpUntil - Date.now()) / 1000),
          detail: 'used up for today'
        })
        continue
      }
      try {
        return await callGemini(req, apiKey, candidates[i])
      } catch (err) {
        lastErr = err
        const msg = err instanceof Error ? err.message : String(err)
        const kind = classifyLlmError(err)
        // A search-tool call has its own quota: its refusal must not mark the model used up for
        // the ordinary calls that share it.
        if (kind === 'daily-cap' && !req.webSearch) {
          const resetAt = markModelDailyExhausted(provider, apiKey, candidates[i], err)
          earliestReset = earliestReset ? Math.min(earliestReset, resetAt) : resetAt
        }
        if (!req.signal.aborted) {
          const hint = parseRetryDelayMs(err)
          reportAttempt({
            provider,
            model: candidates[i],
            keyRole,
            kind,
            retryInSec: hint ? Math.round(hint / 1000) : undefined,
            detail: errorDetail(err)
          })
        }
        const canRotateModel =
          !req.signal.aborted &&
          (isRateLimitError(err) || isTransientOverload(err) || /\b404\b|not found/i.test(msg))
        if (!canRotateModel) throw err
      }
    }
    // Every candidate on this key is used up for the day (now or earlier): one clear error with the
    // reset time, so callers pause until then instead of retrying a cap that can't clear.
    const allDailyCapped =
      earliestReset > 0 && candidates.every((m) => modelDailyExhaustedUntil(provider, apiKey, m) > 0)
    if (allDailyCapped) {
      reportAttempt({
        provider,
        model: candidates.join(' / '),
        keyRole,
        kind: 'daily-cap',
        retryInSec: Math.round((earliestReset - Date.now()) / 1000),
        detail: 'every model on this key is used up for today'
      })
      throw new DailyQuotaExhaustedError(earliestReset, `${keyRole} key`)
    }
    throw lastErr
  }
  try {
    if (provider === 'hosted-proxy') return await callHostedProxy(req, apiKey, model)
    if (provider === 'anthropic') return await callAnthropic(req, apiKey, model)
    return await callOpenAiCompatible(req, provider, apiKey, model)
  } catch (err) {
    if (!req.signal.aborted) {
      const hint = parseRetryDelayMs(err)
      reportAttempt({
        provider,
        model,
        keyRole,
        kind: classifyLlmError(err),
        retryInSec: hint ? Math.round(hint / 1000) : undefined,
        detail: errorDetail(err)
      })
    }
    throw err
  }
}

// eval seam (docs/quality/process.md §0): the offline eval runner (eval/llm-tap.ts) sees every model
// request first and may answer it. Dev builds only: ignored in a packaged app, and null when unset.
let llmInterceptor: ((req: LlmJsonRequest) => Promise<LlmJsonResponse | null>) | null = null

export function setLlmInterceptor(fn: ((req: LlmJsonRequest) => Promise<LlmJsonResponse | null>) | null): void {
  llmInterceptor = fn
}

export function hasLlmInterceptor(): boolean {
  return llmInterceptor !== null
}

function isPackagedApp(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { isPackaged?: boolean } }
    return Boolean(electron?.app?.isPackaged)
  } catch {
    return false
  }
}

/**
 * Provider-agnostic JSON generation with automatic Primary -> Backup failover on 429/503,
 * adaptive RPM pacing, and active cooldown direct-to-backup routing.
 */
export async function generateStructuredJson(req: LlmJsonRequest): Promise<LlmJsonResponse> {
  // eval seam (docs/quality/process.md §0)
  if (llmInterceptor && !isPackagedApp()) {
    const intercepted = await llmInterceptor(req)
    if (intercepted) return intercepted
  }
  return routeStructuredJson(req)
}

/** Splits primary + single/multi backup key inputs into a deduplicated ordered failover pool. */
export function parseApiKeyPool(
  primaryKey: string,
  backupApiKey?: string,
  backupApiKeys?: readonly string[]
): Array<{ key: string; provider: LlmProvider; isPrimary: boolean }> {
  const seen = new Set<string>()
  const out: Array<{ key: string; provider: LlmProvider; isPrimary: boolean }> = []
  const push = (raw: string, isPrimary: boolean): void => {
    const key = (raw || '').trim()
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ key, provider: detectProviderFromKey(key), isPrimary })
  }
  push(primaryKey, true)
  if (backupApiKey) {
    for (const part of backupApiKey.split(/[\r\n,;\s]+/)) {
      push(part, false)
    }
  }
  if (backupApiKeys) {
    for (const part of backupApiKeys) {
      push(part, false)
    }
  }
  return out
}

const SCAN_CACHE_TTL_MS = 90_000
const SCAN_CACHE_MAX_ENTRIES = 24
const scanResponseCache = new Map<string, { expiresAt: number; response: LlmJsonResponse }>()

function scanCacheKeyFor(req: LlmJsonRequest): string | null {
  if (req.taskRole !== 'scan' || req.webSearch || req.endpointOverride || (req.images?.length ?? 0) > 0) {
    return null
  }
  const raw = `${req.tier}|${req.systemInstruction}|${req.cacheableContext || ''}|${req.promptText}`
  let h1 = 2166136261
  let h2 = 5381
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 16777619)
    h2 = ((h2 << 5) + h2) ^ ch
  }
  return `${raw.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`
}

/** Clears the short-TTL read-only scan deduplication cache (tests). */
export function clearScanDedupeCacheForTests(): void {
  scanResponseCache.clear()
}

/** The router itself (mock solver or real providers), without the eval interceptor. */
export async function routeStructuredJson(req: LlmJsonRequest): Promise<LlmJsonResponse> {
  const startedAt = Date.now()
  const emitUsage = (res: LlmJsonResponse): LlmJsonResponse => {
    const usage: LlmUsageStats = res.usage
      ? finalizeUsage(res.model, res.usage)
      : { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 }
    const out: LlmJsonResponse = res.usage ? { ...res, usage } : res
    reportUsage({
      provider: out.provider,
      model: out.model,
      tier: req.tier,
      taskRole: req.taskRole,
      usedBackup: out.usedBackup,
      latencyMs: Math.max(0, Date.now() - startedAt),
      usage,
      estimatedCacheSavingsUsd: estimateCacheSavingsUsd(out.model, usage)
    })
    return out
  }

  if (isMockSolverEnabled()) {
    return emitUsage(await mockGenerateStructuredJson(req))
  }

  // Short-TTL deduplication for identical read-only scan prompts (0 API calls on duplicate sweeps)
  const scanKey = scanCacheKeyFor(req)
  if (scanKey) {
    const hit = scanResponseCache.get(scanKey)
    if (hit && hit.expiresAt > Date.now()) {
      return emitUsage({ ...hit.response })
    }
    if (hit) scanResponseCache.delete(scanKey)
  }

  const pool = parseApiKeyPool(req.apiKey, req.backupApiKey, req.backupApiKeys)
  if (pool.length === 0) {
    throw new Error('No API key configured')
  }

  // Partition into healthy keys first (not in active 429 cooldown), then cooling keys.
  // Daily-capped Gemini keys are skipped inside dispatchSingleProvider (0 network requests, emits skipped-daily-cap telemetry).
  const healthy = pool.filter(
    (entry) => getProviderCooldownRemainingMs(entry.provider, entry.key) === 0
  )
  let ordered = healthy.length > 0 ? healthy : pool
  // Fast-triage optimization: for text-only `scan` calls (no images, no Google webSearch),
  // prefer a healthy Groq key in the pool first (300+ tok/s off-Gemini quota) to preserve Gemini RPM.
  if (
    req.taskRole === 'scan' &&
    !req.webSearch &&
    (req.images?.length ?? 0) === 0
  ) {
    const groqHealthy = ordered.filter((e) => e.provider === 'groq')
    if (groqHealthy.length > 0) {
      ordered = [...groqHealthy, ...ordered.filter((e) => e.provider !== 'groq')]
    }
  }

  if (!ordered[0].isPrimary && pool[0]) {
    req.onFailover?.(
      pool[0].provider,
      ordered[0].provider,
      'Primary key in active rate-limit cooldown — routed directly to next healthy key'
    )
  }

  let lastErr: unknown
  let earliestDailyReset = 0
  let dailyExhaustedCount = 0

  for (let i = 0; i < ordered.length; i++) {
    if (req.signal.aborted) throw new Error('Aborted')
    const entry = ordered[i]
    try {
      if (!req.endpointOverride) {
        await paceRequestForKey(entry.provider, entry.key, req.signal)
      }
      const res = await dispatchSingleProvider(
        req,
        entry.key,
        entry.isPrimary,
        entry.isPrimary ? 'primary' : 'backup'
      )
      const finalRes: LlmJsonResponse = { ...res, usedBackup: !entry.isPrimary }
      if (scanKey) {
        if (scanResponseCache.size >= SCAN_CACHE_MAX_ENTRIES) {
          const oldestKey = scanResponseCache.keys().next().value
          if (oldestKey) scanResponseCache.delete(oldestKey)
        }
        scanResponseCache.set(scanKey, { expiresAt: Date.now() + SCAN_CACHE_TTL_MS, response: finalRes })
      }
      return emitUsage(finalRes)
    } catch (err) {
      lastErr = err
      if (err instanceof DailyQuotaExhaustedError) {
        dailyExhaustedCount += 1
        earliestDailyReset = earliestDailyReset ? Math.min(earliestDailyReset, err.resetAt) : err.resetAt
      } else if (isRateLimitError(err) && !isDailyQuotaError(err) && !req.webSearch) {
        recordProviderRateLimit(entry.provider, entry.key, computeRateLimitWaitMs(err, 0))
      }

      const nextEntry = ordered[i + 1]
      const canFailover =
        Boolean(nextEntry) &&
        !req.signal.aborted &&
        (isRateLimitError(err) || isTransientOverload(err))
      if (!canFailover) {
        if (dailyExhaustedCount === ordered.length && earliestDailyReset > 0) {
          throw new DailyQuotaExhaustedError(
            earliestDailyReset,
            ordered.length > 1 ? `all ${ordered.length} saved keys` : 'primary key'
          )
        }
        throw err
      }

      req.onFailover?.(
        entry.provider,
        nextEntry!.provider,
        err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)
      )
    }
  }

  if (dailyExhaustedCount === ordered.length && earliestDailyReset > 0) {
    throw new DailyQuotaExhaustedError(
      earliestDailyReset,
      ordered.length > 1 ? `all ${ordered.length} saved keys` : 'primary key'
    )
  }
  throw lastErr
}
