/**
 * Hosted Structured LLM Proxy (`POST /v1/llm/structured`).
 *
 * Matches the desktop client's `callHostedProxy` wire contract (`llm-router.ts`):
 *  - Accepts `{ tier, taskRole, systemInstruction, cacheableContext, promptText, images, thinkingLevel, maxOutputTokens }`
 *  - Enforces per-user RPM + daily token and USD budget guardrails (`429` + numeric `Retry-After`)
 *  - Forwards to Anthropic, OpenAI, OpenRouter, or Gemini with provider prompt-cache pass-through
 *  - Returns `{ text, model, finishReason, usage: { promptTokens, completionTokens, cachedReadTokens?, cachedWriteTokens?, estimatedCostUsd } }`
 *  - Never logs prompt contents, API keys, or student data.
 */
import { Hono } from 'hono'
import type { ApiConfig } from '../config/env.js'
import type { ApiEnv } from '../middleware/auth.js'

export type StructuredTier = 'fast' | 'deep'
export type StructuredTaskRole = 'planner' | 'solver' | 'writer' | 'vision' | 'classifier'
export type StructuredThinkingLevel = 'none' | 'low' | 'medium' | 'high'
export type UpstreamProvider = 'anthropic' | 'openai' | 'openrouter' | 'gemini'

export interface StructuredImageInput {
  mimeType: string
  dataBase64: string
}

export interface StructuredProxyRequest {
  tier: StructuredTier
  taskRole?: StructuredTaskRole
  systemInstruction: string
  cacheableContext?: string
  promptText: string
  images?: StructuredImageInput[]
  thinkingLevel?: StructuredThinkingLevel
  maxOutputTokens: number
}

export interface StructuredProxyUsage {
  promptTokens: number
  completionTokens: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
  estimatedCostUsd: number
}

export interface StructuredProxyResponse {
  text: string
  model: string
  finishReason?: string
  usage: StructuredProxyUsage
}

const VALID_TIERS = new Set<StructuredTier>(['fast', 'deep'])
const VALID_ROLES = new Set<StructuredTaskRole>(['planner', 'solver', 'writer', 'vision', 'classifier'])
const VALID_THINKING = new Set<StructuredThinkingLevel>(['none', 'low', 'medium', 'high'])

const MAX_SYSTEM_CHARS = 80_000
const MAX_CACHEABLE_CHARS = 400_000
const MAX_PROMPT_CHARS = 300_000
const MAX_IMAGES = 12
const MAX_IMAGE_BASE64_CHARS = 8_000_000
const MAX_OUTPUT_TOKENS = 32_768

export function validateStructuredRequest(
  raw: unknown
): { ok: true; value: StructuredProxyRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' }
  }
  const obj = raw as Record<string, unknown>

  if (typeof obj.tier !== 'string' || !VALID_TIERS.has(obj.tier as StructuredTier)) {
    return { ok: false, error: 'Field "tier" must be "fast" or "deep".' }
  }
  if (obj.taskRole !== undefined && (typeof obj.taskRole !== 'string' || !VALID_ROLES.has(obj.taskRole as StructuredTaskRole))) {
    return { ok: false, error: 'Field "taskRole" must be one of planner, solver, writer, vision, classifier.' }
  }
  if (typeof obj.systemInstruction !== 'string' || !obj.systemInstruction.trim()) {
    return { ok: false, error: 'Field "systemInstruction" must be a non-empty string.' }
  }
  if (obj.systemInstruction.length > MAX_SYSTEM_CHARS) {
    return { ok: false, error: `Field "systemInstruction" exceeds ${MAX_SYSTEM_CHARS} characters.` }
  }
  if (obj.cacheableContext !== undefined) {
    if (typeof obj.cacheableContext !== 'string') {
      return { ok: false, error: 'Field "cacheableContext" must be a string.' }
    }
    if (obj.cacheableContext.length > MAX_CACHEABLE_CHARS) {
      return { ok: false, error: `Field "cacheableContext" exceeds ${MAX_CACHEABLE_CHARS} characters.` }
    }
  }
  if (typeof obj.promptText !== 'string' || !obj.promptText.trim()) {
    return { ok: false, error: 'Field "promptText" must be a non-empty string.' }
  }
  if (obj.promptText.length > MAX_PROMPT_CHARS) {
    return { ok: false, error: `Field "promptText" exceeds ${MAX_PROMPT_CHARS} characters.` }
  }
  if (obj.thinkingLevel !== undefined && (typeof obj.thinkingLevel !== 'string' || !VALID_THINKING.has(obj.thinkingLevel as StructuredThinkingLevel))) {
    return { ok: false, error: 'Field "thinkingLevel" must be none, low, medium, or high.' }
  }

  let images: StructuredImageInput[] | undefined
  if (obj.images !== undefined) {
    if (!Array.isArray(obj.images) || obj.images.length > MAX_IMAGES) {
      return { ok: false, error: `Field "images" must be an array of at most ${MAX_IMAGES} images.` }
    }
    images = []
    for (const img of obj.images) {
      if (!img || typeof img !== 'object' || Array.isArray(img)) {
        return { ok: false, error: 'Each image must be an object with mimeType and dataBase64.' }
      }
      const rec = img as Record<string, unknown>
      if (typeof rec.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(rec.mimeType)) {
        return { ok: false, error: 'Each image must have a valid image/* mimeType.' }
      }
      if (typeof rec.dataBase64 !== 'string' || !rec.dataBase64.length || rec.dataBase64.length > MAX_IMAGE_BASE64_CHARS) {
        return { ok: false, error: 'Each image must have non-empty dataBase64 within size limits.' }
      }
      images.push({ mimeType: rec.mimeType, dataBase64: rec.dataBase64 })
    }
  }

  let maxOutputTokens = 16_384
  if (obj.maxOutputTokens !== undefined) {
    if (typeof obj.maxOutputTokens !== 'number' || !Number.isFinite(obj.maxOutputTokens) || obj.maxOutputTokens < 64) {
      return { ok: false, error: 'Field "maxOutputTokens" must be a number >= 64.' }
    }
    maxOutputTokens = Math.min(MAX_OUTPUT_TOKENS, Math.floor(obj.maxOutputTokens))
  }

  return {
    ok: true,
    value: {
      tier: obj.tier as StructuredTier,
      ...(obj.taskRole ? { taskRole: obj.taskRole as StructuredTaskRole } : {}),
      systemInstruction: obj.systemInstruction,
      ...(typeof obj.cacheableContext === 'string' && obj.cacheableContext.trim()
        ? { cacheableContext: obj.cacheableContext }
        : {}),
      promptText: obj.promptText,
      ...(images && images.length > 0 ? { images } : {}),
      ...(obj.thinkingLevel ? { thinkingLevel: obj.thinkingLevel as StructuredThinkingLevel } : {}),
      maxOutputTokens
    }
  }
}

interface ModelPricing {
  inputPer1M: number
  outputPer1M: number
  cachedReadPer1M: number
  cachedWritePer1M: number
}

const PRICING_TABLE: Array<[RegExp, ModelPricing]> = [
  [/claude-3-5-haiku|claude-haiku-4/i, { inputPer1M: 0.8, outputPer1M: 4.0, cachedReadPer1M: 0.08, cachedWritePer1M: 1.0 }],
  [/claude-sonnet-4|claude-3-7-sonnet|claude-3-5-sonnet/i, { inputPer1M: 3.0, outputPer1M: 15.0, cachedReadPer1M: 0.3, cachedWritePer1M: 3.75 }],
  [/claude-opus-4/i, { inputPer1M: 15.0, outputPer1M: 75.0, cachedReadPer1M: 1.5, cachedWritePer1M: 18.75 }],
  [/gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini/i, { inputPer1M: 0.15, outputPer1M: 0.6, cachedReadPer1M: 0.075, cachedWritePer1M: 0.15 }],
  [/gpt-4o|gpt-4\.1|gpt-5/i, { inputPer1M: 2.5, outputPer1M: 10.0, cachedReadPer1M: 1.25, cachedWritePer1M: 2.5 }],
  [/gemini-.*flash-lite/i, { inputPer1M: 0.075, outputPer1M: 0.3, cachedReadPer1M: 0.01875, cachedWritePer1M: 0.075 }],
  [/gemini-.*flash/i, { inputPer1M: 0.15, outputPer1M: 0.6, cachedReadPer1M: 0.0375, cachedWritePer1M: 0.15 }],
  [/gemini-.*pro/i, { inputPer1M: 1.25, outputPer1M: 10.0, cachedReadPer1M: 0.3125, cachedWritePer1M: 1.25 }]
]

export function estimateProxyCostUsd(
  model: string,
  usage: { promptTokens: number; completionTokens: number; cachedReadTokens?: number; cachedWriteTokens?: number }
): number {
  const pricing =
    PRICING_TABLE.find(([re]) => re.test(model))?.[1] ?? {
      inputPer1M: 1.0,
      outputPer1M: 4.0,
      cachedReadPer1M: 0.25,
      cachedWritePer1M: 1.0
    }
  const cachedRead = Math.max(0, usage.cachedReadTokens ?? 0)
  const cachedWrite = Math.max(0, usage.cachedWriteTokens ?? 0)
  const uncachedPrompt = Math.max(0, usage.promptTokens - cachedRead - cachedWrite)
  const usd =
    (uncachedPrompt * pricing.inputPer1M +
      cachedRead * pricing.cachedReadPer1M +
      cachedWrite * pricing.cachedWritePer1M +
      Math.max(0, usage.completionTokens) * pricing.outputPer1M) /
    1_000_000
  return Math.round(usd * 1_000_000) / 1_000_000
}

export class StructuredProxyGuardrails {
  private readonly minuteWindow = new Map<string, number[]>()
  private readonly dailyTotals = new Map<string, { dayKey: string; tokens: number; usd: number }>()

  constructor(
    private readonly limits: { rpmLimit: number; dailyTokenCap: number; dailyUsdCap: number },
    private readonly now: () => number = Date.now
  ) {}

  private utcDayKey(ts: number): string {
    return new Date(ts).toISOString().slice(0, 10)
  }

  private secondsUntilNextUtcDay(ts: number): number {
    const d = new Date(ts)
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
    return Math.max(1, Math.ceil((next - ts) / 1000))
  }

  checkBeforeCall(userId: string): { allowed: true } | { allowed: false; code: 'rpm_limit' | 'daily_budget'; retryAfterSec: number; message: string } {
    const ts = this.now()
    const cutoff = ts - 60_000
    const recent = (this.minuteWindow.get(userId) ?? []).filter((t) => t > cutoff)
    if (recent.length >= this.limits.rpmLimit) {
      const oldest = recent[0] ?? ts
      const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - ts) / 1000))
      this.minuteWindow.set(userId, recent)
      return {
        allowed: false,
        code: 'rpm_limit',
        retryAfterSec,
        message: `Rate limit reached (${this.limits.rpmLimit} requests/min).`
      }
    }

    const dayKey = this.utcDayKey(ts)
    const daily = this.dailyTotals.get(userId)
    if (daily && daily.dayKey === dayKey) {
      if (daily.tokens >= this.limits.dailyTokenCap) {
        return {
          allowed: false,
          code: 'daily_budget',
          retryAfterSec: this.secondsUntilNextUtcDay(ts),
          message: `Daily token allowance reached (${this.limits.dailyTokenCap} tokens).`
        }
      }
      if (daily.usd >= this.limits.dailyUsdCap) {
        return {
          allowed: false,
          code: 'daily_budget',
          retryAfterSec: this.secondsUntilNextUtcDay(ts),
          message: `Daily spend guardrail reached ($${this.limits.dailyUsdCap.toFixed(2)}).`
        }
      }
    }

    recent.push(ts)
    this.minuteWindow.set(userId, recent)
    return { allowed: true }
  }

  recordUsage(userId: string, usage: StructuredProxyUsage): void {
    const ts = this.now()
    const dayKey = this.utcDayKey(ts)
    const cur = this.dailyTotals.get(userId)
    const totalTokens = Math.max(0, usage.promptTokens) + Math.max(0, usage.completionTokens)
    if (!cur || cur.dayKey !== dayKey) {
      this.dailyTotals.set(userId, { dayKey, tokens: totalTokens, usd: usage.estimatedCostUsd })
      return
    }
    cur.tokens += totalTokens
    cur.usd = Math.round((cur.usd + usage.estimatedCostUsd) * 1_000_000) / 1_000_000
  }

  getDailyUsage(userId: string): { tokens: number; usd: number } {
    const dayKey = this.utcDayKey(this.now())
    const cur = this.dailyTotals.get(userId)
    if (!cur || cur.dayKey !== dayKey) return { tokens: 0, usd: 0 }
    return { tokens: cur.tokens, usd: cur.usd }
  }
}

export function selectUpstream(
  config: ApiConfig,
  req: StructuredProxyRequest
): { provider: UpstreamProvider; apiKey: string; model: string } | null {
  const available: Array<{ provider: UpstreamProvider; apiKey: string }> = []
  if (config.anthropicApiKey) available.push({ provider: 'anthropic', apiKey: config.anthropicApiKey })
  if (config.openrouterApiKey) available.push({ provider: 'openrouter', apiKey: config.openrouterApiKey })
  if (config.openaiApiKey) available.push({ provider: 'openai', apiKey: config.openaiApiKey })
  if (config.geminiApiKey) available.push({ provider: 'gemini', apiKey: config.geminiApiKey })
  if (available.length === 0) return null

  const chosen =
    config.proxyUpstreamProvider !== 'auto'
      ? available.find((a) => a.provider === config.proxyUpstreamProvider) ?? null
      : req.tier === 'deep' || req.taskRole === 'writer'
        ? available[0]
        : available.find((a) => a.provider === 'gemini') ?? available[0]

  if (!chosen) return null

  const modelOverride =
    req.taskRole === 'writer' && config.proxyModelWriter
      ? config.proxyModelWriter
      : req.tier === 'deep' && config.proxyModelDeep
        ? config.proxyModelDeep
        : req.tier === 'fast' && config.proxyModelFast
          ? config.proxyModelFast
          : ''

  if (modelOverride) {
    return { ...chosen, model: modelOverride }
  }

  const isDeep = req.tier === 'deep' || req.taskRole === 'writer'
  const defaultModel: Record<UpstreamProvider, string> = {
    anthropic: isDeep ? 'claude-sonnet-4-20250514' : 'claude-3-5-haiku-latest',
    openai: isDeep ? 'gpt-4o' : 'gpt-4o-mini',
    openrouter: isDeep ? 'anthropic/claude-sonnet-4' : 'google/gemini-2.5-flash',
    gemini: isDeep ? 'gemini-2.5-pro' : config.geminiModel || 'gemini-2.5-flash'
  }
  return { ...chosen, model: defaultModel[chosen.provider] }
}

class UpstreamHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSec: number | undefined,
    message: string
  ) {
    super(message)
  }
}

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after')?.trim()
  if (raw && /^\d+(?:\.\d+)?$/.test(raw)) return Math.max(1, Math.ceil(Number(raw)))
  return undefined
}

async function forwardAnthropic(
  req: StructuredProxyRequest,
  apiKey: string,
  model: string,
  baseUrl: string,
  fetchImpl: typeof fetch
): Promise<StructuredProxyResponse> {
  const systemBlocks: Array<Record<string, unknown>> = [
    { type: 'text', text: req.systemInstruction, cache_control: { type: 'ephemeral' } }
  ]
  if (req.cacheableContext) {
    systemBlocks.push({
      type: 'text',
      text: req.cacheableContext,
      cache_control: { type: 'ephemeral' }
    })
  }
  const userContent: Array<Record<string, unknown>> = []
  for (const img of req.images ?? []) {
    userContent.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 }
    })
  }
  userContent.push({ type: 'text', text: req.promptText })

  const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      max_tokens: req.maxOutputTokens,
      system: systemBlocks,
      messages: [{ role: 'user', content: userContent }]
    })
  })

  const raw = await res.text()
  if (!res.ok) {
    throw new UpstreamHttpError(res.status, parseRetryAfter(res), `Anthropic HTTP ${res.status}: ${raw.slice(0, 240)}`)
  }
  const json = JSON.parse(raw) as {
    model?: string
    stop_reason?: string
    content?: Array<{ type?: string; text?: string }>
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
  if (!text) throw new Error('Anthropic returned an empty response')

  const resolvedModel = json.model || model
  const cachedRead = json.usage?.cache_read_input_tokens ?? 0
  const cachedWrite = json.usage?.cache_creation_input_tokens ?? 0
  const promptTokens = (json.usage?.input_tokens ?? 0) + cachedRead + cachedWrite
  const completionTokens = json.usage?.output_tokens ?? 0

  return {
    text,
    model: resolvedModel,
    finishReason: json.stop_reason,
    usage: {
      promptTokens,
      completionTokens,
      ...(json.usage?.cache_read_input_tokens !== undefined ? { cachedReadTokens: cachedRead } : {}),
      ...(json.usage?.cache_creation_input_tokens !== undefined ? { cachedWriteTokens: cachedWrite } : {}),
      estimatedCostUsd: estimateProxyCostUsd(resolvedModel, {
        promptTokens,
        completionTokens,
        cachedReadTokens: cachedRead,
        cachedWriteTokens: cachedWrite
      })
    }
  }
}

async function forwardOpenAiCompatible(
  req: StructuredProxyRequest,
  provider: 'openai' | 'openrouter',
  apiKey: string,
  model: string,
  baseUrl: string,
  fetchImpl: typeof fetch
): Promise<StructuredProxyResponse> {
  const isClaudeOnOpenRouter = provider === 'openrouter' && /claude/i.test(model)
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: req.systemInstruction }
  ]

  const userParts: Array<Record<string, unknown>> = []
  if (req.cacheableContext) {
    userParts.push({
      type: 'text',
      text: req.cacheableContext,
      ...(isClaudeOnOpenRouter ? { cache_control: { type: 'ephemeral' } } : {})
    })
  }
  for (const img of req.images ?? []) {
    userParts.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` }
    })
  }
  userParts.push({ type: 'text', text: req.promptText })
  messages.push({ role: 'user', content: userParts.length === 1 && !isClaudeOnOpenRouter ? req.promptText : userParts })

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  }
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://autofilldesk.app'
    headers['X-Title'] = 'AutoFill Desk'
  }

  const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      max_tokens: req.maxOutputTokens,
      messages
    })
  })
  const raw = await res.text()
  if (!res.ok) {
    throw new UpstreamHttpError(res.status, parseRetryAfter(res), `${provider} HTTP ${res.status}: ${raw.slice(0, 240)}`)
  }
  const json = JSON.parse(raw) as {
    model?: string
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number }
    }
  }
  const text = json.choices?.[0]?.message?.content ?? ''
  if (!text) throw new Error(`${provider} returned an empty response`)

  const resolvedModel = json.model || model
  const promptTokens = json.usage?.prompt_tokens ?? 0
  const completionTokens = json.usage?.completion_tokens ?? 0
  const cachedRead = json.usage?.prompt_tokens_details?.cached_tokens

  return {
    text,
    model: resolvedModel,
    finishReason: json.choices?.[0]?.finish_reason,
    usage: {
      promptTokens,
      completionTokens,
      ...(cachedRead !== undefined ? { cachedReadTokens: cachedRead } : {}),
      estimatedCostUsd: estimateProxyCostUsd(resolvedModel, {
        promptTokens,
        completionTokens,
        cachedReadTokens: cachedRead ?? 0
      })
    }
  }
}

async function forwardGemini(
  req: StructuredProxyRequest,
  apiKey: string,
  model: string,
  baseUrl: string,
  fetchImpl: typeof fetch
): Promise<StructuredProxyResponse> {
  const parts: Array<Record<string, unknown>> = []
  if (req.cacheableContext) {
    parts.push({ text: req.cacheableContext })
  }
  for (const img of req.images ?? []) {
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } })
  }
  parts.push({ text: req.promptText })

  const url = `${baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.systemInstruction }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: req.maxOutputTokens }
    })
  })
  const raw = await res.text()
  if (!res.ok) {
    throw new UpstreamHttpError(res.status, parseRetryAfter(res), `Gemini HTTP ${res.status}: ${raw.slice(0, 240)}`)
  }
  const json = JSON.parse(raw) as {
    modelVersion?: string
    candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>
    usageMetadata?: {
      promptTokenCount?: number
      candidatesTokenCount?: number
      cachedContentTokenCount?: number
    }
  }
  const text = (json.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
  if (!text) throw new Error('Gemini returned an empty response')

  const resolvedModel = json.modelVersion || model
  const promptTokens = json.usageMetadata?.promptTokenCount ?? 0
  const completionTokens = json.usageMetadata?.candidatesTokenCount ?? 0
  const cachedRead = json.usageMetadata?.cachedContentTokenCount

  return {
    text,
    model: resolvedModel,
    finishReason: json.candidates?.[0]?.finishReason,
    usage: {
      promptTokens,
      completionTokens,
      ...(cachedRead !== undefined ? { cachedReadTokens: cachedRead } : {}),
      estimatedCostUsd: estimateProxyCostUsd(resolvedModel, {
        promptTokens,
        completionTokens,
        cachedReadTokens: cachedRead ?? 0
      })
    }
  }
}

export interface StructuredRoutesOptions {
  guardrails?: StructuredProxyGuardrails
  fetchImpl?: typeof fetch
  now?: () => number
}

export function createStructuredLlmRoutes(
  config: ApiConfig,
  opts: StructuredRoutesOptions = {}
): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>()
  const guardrails =
    opts.guardrails ??
    new StructuredProxyGuardrails(
      {
        rpmLimit: config.proxyRpmLimit,
        dailyTokenCap: config.proxyDailyTokenCap,
        dailyUsdCap: config.proxyDailyUsdCap
      },
      opts.now
    )
  const fetchImpl = opts.fetchImpl ?? fetch

  routes.post('/structured', async (c) => {
    const user = c.get('user')
    let rawBody: unknown
    try {
      rawBody = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const parsed = validateStructuredRequest(rawBody)
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400)
    }

    const gate = guardrails.checkBeforeCall(user.userId)
    if (!gate.allowed) {
      c.header('Retry-After', String(gate.retryAfterSec))
      return c.json({ error: gate.message, code: gate.code, retryAfterSec: gate.retryAfterSec }, 429)
    }

    const upstream = selectUpstream(config, parsed.value)
    if (!upstream) {
      return c.json({ error: 'No upstream LLM provider is configured on this proxy.' }, 503)
    }

    const startedAt = Date.now()
    try {
      let result: StructuredProxyResponse
      if (upstream.provider === 'anthropic') {
        const base = config.upstreamBaseUrls?.anthropic ?? 'https://api.anthropic.com'
        result = await forwardAnthropic(parsed.value, upstream.apiKey, upstream.model, base, fetchImpl)
      } else if (upstream.provider === 'openai') {
        const base = config.upstreamBaseUrls?.openai ?? 'https://api.openai.com/v1'
        result = await forwardOpenAiCompatible(parsed.value, 'openai', upstream.apiKey, upstream.model, base, fetchImpl)
      } else if (upstream.provider === 'openrouter') {
        const base = config.upstreamBaseUrls?.openrouter ?? 'https://openrouter.ai/api/v1'
        result = await forwardOpenAiCompatible(parsed.value, 'openrouter', upstream.apiKey, upstream.model, base, fetchImpl)
      } else {
        const base = config.upstreamBaseUrls?.gemini ?? 'https://generativelanguage.googleapis.com'
        result = await forwardGemini(parsed.value, upstream.apiKey, upstream.model, base, fetchImpl)
      }

      guardrails.recordUsage(user.userId, result.usage)
      console.log(
        JSON.stringify({
          event: 'llm_structured_ok',
          userId: user.userId,
          tier: parsed.value.tier,
          taskRole: parsed.value.taskRole ?? null,
          provider: upstream.provider,
          model: result.model,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          cachedReadTokens: result.usage.cachedReadTokens ?? 0,
          estimatedCostUsd: result.usage.estimatedCostUsd,
          latencyMs: Date.now() - startedAt
        })
      )
      return c.json(result, 200)
    } catch (err) {
      if (err instanceof UpstreamHttpError) {
        if (err.retryAfterSec) c.header('Retry-After', String(err.retryAfterSec))
        const status = err.status === 429 || err.status === 503 || err.status === 502 || err.status === 504 ? err.status : 502
        return c.json({ error: err.message, ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}) }, status as 429 | 502 | 503 | 504)
      }
      return c.json({ error: err instanceof Error ? err.message : 'Upstream LLM error' }, 502)
    }
  })

  return routes
}
