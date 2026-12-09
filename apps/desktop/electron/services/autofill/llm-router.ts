import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai'
import { isRateLimitError, isTransientOverload } from './rate-limit'

export type LlmProvider = 'gemini' | 'openrouter' | 'openai' | 'anthropic'
export type EngineTier = 'turbo' | 'deep'

export interface LlmInlineImage {
  mimeType: string
  dataBase64: string
  caption?: string
}

export interface LlmJsonRequest {
  apiKey: string
  backupApiKey?: string
  tier: EngineTier
  /** Explicit Gemini model override when provider === 'gemini' */
  geminiModelOverride?: string
  systemInstruction: string
  promptText: string
  images?: LlmInlineImage[]
  geminiSchema?: Schema
  thinkingLevel?: 'LOW' | 'MEDIUM'
  maxOutputTokens?: number
  signal: AbortSignal
  /** Optional base URL override for local tests */
  endpointOverride?: Partial<Record<LlmProvider, string>>
  onFailover?: (from: LlmProvider, to: LlmProvider, reason: string) => void
}

export interface LlmJsonResponse {
  text: string
  provider: LlmProvider
  model: string
  finishReason?: string
  usedBackup: boolean
}

/**
 * Automatically detects the AI provider from the API key prefix so the user never has to
 * configure provider dropdowns or raw model strings.
 */
export function detectProviderFromKey(apiKey: string): LlmProvider {
  const k = (apiKey || '').trim()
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
  }
}

export function resolveModelForProvider(
  provider: LlmProvider,
  tier: EngineTier,
  geminiOverride?: string
): string {
  switch (provider) {
    case 'gemini':
      if (geminiOverride && geminiOverride.trim()) return geminiOverride.trim()
      return tier === 'deep' ? 'gemini-3.5-flash' : 'gemini-3.5-flash-lite'
    case 'openrouter':
      return tier === 'deep' ? 'google/gemini-2.5-flash' : 'openai/gpt-4.1-mini'
    case 'openai':
      return tier === 'deep' ? 'gpt-4.1' : 'gpt-4.1-mini'
    case 'anthropic':
      return tier === 'deep' ? 'claude-sonnet-4-20250514' : 'claude-3-5-haiku-latest'
  }
}

async function callGemini(req: LlmJsonRequest, apiKey: string, model: string): Promise<LlmJsonResponse> {
  const client = new GoogleGenAI({ apiKey })
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = []
  for (const img of req.images ?? []) {
    if (img.caption) parts.push({ text: img.caption })
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } })
  }
  parts.push({ text: req.promptText })

  const level = req.thinkingLevel === 'MEDIUM' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW
  const response = await client.models.generateContent({
    model,
    contents: [{ role: 'user', parts }],
    config: {
      systemInstruction: req.systemInstruction,
      temperature: 0,
      maxOutputTokens: req.maxOutputTokens ?? 16384,
      responseMimeType: 'application/json',
      ...(req.geminiSchema ? { responseSchema: req.geminiSchema } : {}),
      ...(/gemini-(?:[3-9]|\d{2,})/.test(model) || /-latest$/.test(model)
        ? { thinkingConfig: { thinkingLevel: level } }
        : {}),
      abortSignal: req.signal
    }
  })

  const text = response.text || ''
  const finishReason = String(response.candidates?.[0]?.finishReason || '')
  if (!text) {
    throw new Error(`Solver returned no response${finishReason ? ` (${finishReason})` : ''}`)
  }
  return { text, provider: 'gemini', model, finishReason, usedBackup: false }
}

async function callOpenAiCompatible(
  req: LlmJsonRequest,
  provider: 'openai' | 'openrouter',
  apiKey: string,
  model: string
): Promise<LlmJsonResponse> {
  const defaultUrl =
    provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions'
  const url = req.endpointOverride?.[provider] || defaultUrl

  const userContent: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = []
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
      temperature: 0,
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
  }
  const content = json.choices?.[0]?.message?.content || ''
  if (!content) {
    throw new Error(`${providerDisplayName(provider)} returned an empty response`)
  }
  return {
    text: content,
    provider,
    model,
    finishReason: json.choices?.[0]?.finish_reason,
    usedBackup: false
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
      temperature: 0,
      system: `${req.systemInstruction}\n\nRespond with a single valid JSON object ONLY (no prose or markdown fences).`,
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
  }
  const text = (json.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
  if (!text) {
    throw new Error('Claude returned an empty response')
  }
  return {
    text,
    provider: 'anthropic',
    model,
    finishReason: json.stop_reason,
    usedBackup: false
  }
}

async function dispatchSingleProvider(
  req: LlmJsonRequest,
  apiKey: string,
  useGeminiOverride: boolean
): Promise<LlmJsonResponse> {
  const provider = detectProviderFromKey(apiKey)
  const model = resolveModelForProvider(
    provider,
    req.tier,
    useGeminiOverride ? req.geminiModelOverride : undefined
  )
  if (provider === 'gemini') return callGemini(req, apiKey, model)
  if (provider === 'anthropic') return callAnthropic(req, apiKey, model)
  return callOpenAiCompatible(req, provider, apiKey, model)
}

/**
 * Provider-agnostic JSON generation with automatic Primary -> Backup failover on 429/503!
 */
export async function generateStructuredJson(req: LlmJsonRequest): Promise<LlmJsonResponse> {
  const primaryKey = req.apiKey.trim()
  const backupKey = (req.backupApiKey || '').trim()
  const primaryProvider = detectProviderFromKey(primaryKey)

  try {
    return await dispatchSingleProvider(req, primaryKey, true)
  } catch (err) {
    const canFailover =
      Boolean(backupKey) &&
      backupKey !== primaryKey &&
      !req.signal.aborted &&
      (isRateLimitError(err) || isTransientOverload(err))
    if (!canFailover) throw err

    const backupProvider = detectProviderFromKey(backupKey)
    req.onFailover?.(
      primaryProvider,
      backupProvider,
      err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)
    )
    const fallbackRes = await dispatchSingleProvider(req, backupKey, false)
    return { ...fallbackRes, usedBackup: true }
  }
}
