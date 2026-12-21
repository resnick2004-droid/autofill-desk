import { GoogleGenAI } from '@google/genai'
import { isMockSolverEnabled } from '../autofill/mock-solver'
import {
  detectProviderFromKey,
  providerDisplayName,
  recordLlmUsage,
  resolveModelForProvider,
  type LlmProvider,
  type LlmUsageStats
} from '../autofill/llm-router'
import { isRateLimitError, isTransientOverload } from '../autofill/rate-limit'
import { DEFAULT_SYSTEM_INSTRUCTION, type AiProvider, type StreamAnalysisParams } from './types'

export interface ResolvedApiKeys {
  primary: string
  backup: string
}

const DEFAULT_PROMPT = 'Provide the direct answer or exact next action based on this screen.'

/** One Stealth screen answer, reported to the cost meter when its stream ends (also when it ends early). */
function reportStreamUsage(provider: LlmProvider, model: string, startedAt: number, usage: LlmUsageStats | null): void {
  if (!usage) return
  recordLlmUsage({ provider, model, tier: 'turbo', taskRole: 'vision', usedBackup: false, latencyMs: Date.now() - startedAt, usage, purpose: 'stealth' })
}

function shouldFailoverToBackup(error: unknown): boolean {
  if (isRateLimitError(error) || isTransientOverload(error)) return true
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('authentication') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied')
  )
}

async function readSseLines(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onData: (data: string) => boolean | void
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newlineIdx = buffer.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim()
        buffer = buffer.slice(newlineIdx + 1)
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim()
          if (data && onData(data) === true) return
        }
        newlineIdx = buffer.indexOf('\n')
      }
    }

    const trailing = (buffer + decoder.decode()).trim()
    if (trailing.startsWith('data:')) {
      const data = trailing.slice(5).trim()
      if (data) onData(data)
    }
  } finally {
    reader.releaseLock()
  }
}

export class LocalGeminiProvider implements AiProvider {
  readonly name = 'local' as const
  private cachedGeminiKey = ''
  private cachedGeminiClient: GoogleGenAI | null = null

  constructor(
    private readonly fallbackApiKey: string,
    private readonly model: string,
    private readonly getApiKeys?: () => ResolvedApiKeys
  ) {}

  private resolveKeys(): ResolvedApiKeys {
    const dynamic = this.getApiKeys?.()
    const primary = (dynamic?.primary || '').trim() || (this.fallbackApiKey || '').trim()
    const backup = (dynamic?.backup || '').trim()
    if (!primary && backup) {
      return { primary: backup, backup: '' }
    }
    return { primary, backup }
  }

  private getGeminiClient(apiKey: string): GoogleGenAI {
    if (!this.cachedGeminiClient || this.cachedGeminiKey !== apiKey) {
      this.cachedGeminiKey = apiKey
      this.cachedGeminiClient = new GoogleGenAI({ apiKey })
    }
    return this.cachedGeminiClient
  }

  private async streamGemini(
    apiKey: string,
    model: string,
    params: StreamAnalysisParams
  ): Promise<void> {
    const { imageBase64, mimeType = 'image/jpeg', prompt, signal, onChunk } = params
    const client = this.getGeminiClient(apiKey)

    const startedAt = Date.now()
    let usage: LlmUsageStats | null = null
    const responseStream = await client.models.generateContentStream({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType,
                data: imageBase64
              }
            },
            {
              text: prompt || DEFAULT_PROMPT
            }
          ]
        }
      ],
      config: {
        temperature: 0.2,
        maxOutputTokens: 150,
        systemInstruction: DEFAULT_SYSTEM_INSTRUCTION,
        abortSignal: signal
      }
    })

    try {
      for await (const chunk of responseStream) {
        const meta = chunk.usageMetadata
        if (meta) {
          usage = {
            promptTokens: Number(meta.promptTokenCount || 0),
            completionTokens: Number(meta.candidatesTokenCount || 0) + Number(meta.thoughtsTokenCount || 0),
            ...(meta.cachedContentTokenCount !== undefined ? { cachedReadTokens: Number(meta.cachedContentTokenCount || 0) } : {})
          }
        }
        if (signal.aborted) return
        if (chunk.text) {
          onChunk(chunk.text)
        }
      }
    } finally {
      reportStreamUsage('gemini', model, startedAt, usage)
    }
  }

  private async streamOpenAiCompatible(
    provider: 'openai' | 'openrouter',
    apiKey: string,
    model: string,
    params: StreamAnalysisParams
  ): Promise<void> {
    const { imageBase64, mimeType = 'image/jpeg', prompt, signal, onChunk } = params
    const url =
      provider === 'openrouter'
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions'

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
      signal,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 150,
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          { role: 'system', content: DEFAULT_SYSTEM_INSTRUCTION },
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType};base64,${imageBase64}` }
              },
              { type: 'text', text: prompt || DEFAULT_PROMPT }
            ]
          }
        ]
      })
    })

    if (!res.ok) {
      const rawText = await res.text()
      throw new Error(`${providerDisplayName(provider)} HTTP ${res.status}: ${rawText.slice(0, 300)}`)
    }

    const startedAt = Date.now()
    let usage: LlmUsageStats | null = null
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('text/event-stream') && res.body) {
      try {
        await readSseLines(res.body, signal, (data) => {
          if (data === '[DONE]') return true
          try {
            const parsed = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
              usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
            }
            if (parsed.usage) {
              usage = {
                promptTokens: Number(parsed.usage.prompt_tokens || 0),
                completionTokens: Number(parsed.usage.completion_tokens || 0),
                ...(parsed.usage.prompt_tokens_details?.cached_tokens !== undefined
                  ? { cachedReadTokens: Number(parsed.usage.prompt_tokens_details.cached_tokens) }
                  : {})
              }
            }
            const delta =
              parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
            if (delta) onChunk(delta)
          } catch {
            // Ignore non-JSON SSE keepalive frames
          }
          return false
        })
      } finally {
        reportStreamUsage(provider, model, startedAt, usage)
      }
      return
    }
    const rawText = await res.text()
    const json = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    reportStreamUsage(
      provider,
      model,
      startedAt,
      json.usage ? { promptTokens: Number(json.usage.prompt_tokens || 0), completionTokens: Number(json.usage.completion_tokens || 0) } : null
    )
    const content = json.choices?.[0]?.message?.content || ''
    if (content && !signal.aborted) {
      onChunk(content)
    }
  }

  private async streamAnthropic(
    apiKey: string,
    model: string,
    params: StreamAnalysisParams
  ): Promise<void> {
    const { imageBase64, mimeType = 'image/jpeg', prompt, signal, onChunk } = params
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      signal,
      body: JSON.stringify({
        model,
        max_tokens: 150,
        temperature: 0.2,
        stream: true,
        system: DEFAULT_SYSTEM_INSTRUCTION,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: mimeType,
                  data: imageBase64
                }
              },
              { type: 'text', text: prompt || DEFAULT_PROMPT }
            ]
          }
        ]
      })
    })

    if (!res.ok) {
      const rawText = await res.text()
      throw new Error(`Claude HTTP ${res.status}: ${rawText.slice(0, 300)}`)
    }

    const startedAt = Date.now()
    let inputTokens = 0
    let outputTokens = 0
    let cacheRead = 0
    let cacheWrite = 0
    let sawUsage = false
    const claudeUsage = (): LlmUsageStats | null =>
      sawUsage
        ? {
            // Claude's input_tokens leaves out cache reads and writes; the router's prompt count includes them.
            promptTokens: inputTokens + cacheRead + cacheWrite,
            completionTokens: outputTokens,
            cachedReadTokens: cacheRead,
            cachedWriteTokens: cacheWrite
          }
        : null
    const takeUsage = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }): void => {
      sawUsage = true
      if (u.input_tokens !== undefined) inputTokens = Number(u.input_tokens)
      if (u.output_tokens !== undefined) outputTokens = Number(u.output_tokens)
      if (u.cache_read_input_tokens !== undefined) cacheRead = Number(u.cache_read_input_tokens)
      if (u.cache_creation_input_tokens !== undefined) cacheWrite = Number(u.cache_creation_input_tokens)
    }
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('text/event-stream') && res.body) {
      let streamError: string | null = null
      try {
      await readSseLines(res.body, signal, (data) => {
        try {
          const parsed = JSON.parse(data) as {
            type?: string
            delta?: { type?: string; text?: string }
            error?: { message?: string }
            message?: { usage?: Parameters<typeof takeUsage>[0] }
            usage?: Parameters<typeof takeUsage>[0]
          }
          if (parsed.type === 'message_start' && parsed.message?.usage) takeUsage(parsed.message.usage)
          else if (parsed.type === 'message_delta' && parsed.usage) takeUsage(parsed.usage)
          if (
            parsed.type === 'content_block_delta' &&
            parsed.delta?.type === 'text_delta' &&
            typeof parsed.delta.text === 'string' &&
            parsed.delta.text
          ) {
            onChunk(parsed.delta.text)
          } else if (parsed.type === 'error') {
            streamError = parsed.error?.message || 'Claude stream error'
            return true
          }
        } catch {
          // Ignore non-JSON SSE keepalive frames
        }
        return false
      })
      } finally {
        reportStreamUsage('anthropic', model, startedAt, claudeUsage())
      }
      if (streamError) throw new Error(streamError)
      return
    }

    const rawText = await res.text()
    const json = JSON.parse(rawText) as {
      content?: Array<{ type?: string; text?: string }>
      usage?: Parameters<typeof takeUsage>[0]
    }
    if (json.usage) takeUsage(json.usage)
    reportStreamUsage('anthropic', model, startedAt, claudeUsage())
    const text = (json.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('')
    if (text && !signal.aborted) {
      onChunk(text)
    }
  }

  private async streamWithKey(apiKey: string, params: StreamAnalysisParams): Promise<void> {
    const provider = detectProviderFromKey(apiKey)
    if (provider === 'gemini') {
      const model =
        this.model.trim() || resolveModelForProvider('gemini', 'turbo', undefined, 'vision')
      return this.streamGemini(apiKey, model, params)
    }
    if (provider === 'hosted-proxy' || provider === 'groq') {
      throw new Error(
        `${provider === 'groq' ? 'Groq' : 'AutoFill Cloud'} keys are supported for structured AutoFill tasks; add a direct vision provider key for live screen-capture streaming.`
      )
    }
    const model = resolveModelForProvider(provider, 'turbo', undefined, 'vision')
    if (provider === 'anthropic') {
      return this.streamAnthropic(apiKey, model, params)
    }
    return this.streamOpenAiCompatible(provider, apiKey, model, params)
  }

  async streamScreenAnalysis(params: StreamAnalysisParams): Promise<void> {
    if (isMockSolverEnabled()) {
      if (params.signal.aborted) return
      params.onChunk('Mock Stealth Answer: Reject H0 when p-value < 0.05 (chi-square = 9.333, df = 1).')
      return
    }
    const { primary, backup } = this.resolveKeys()
    if (!primary) {
      throw new Error('Missing API key — add one in Settings → Advanced')
    }

    let emittedAny = false
    const wrappedParams: StreamAnalysisParams = {
      ...params,
      onChunk: (text) => {
        if (!text) return
        emittedAny = true
        params.onChunk(text)
      }
    }

    try {
      await this.streamWithKey(primary, wrappedParams)
    } catch (error) {
      const canFailover =
        !emittedAny &&
        Boolean(backup) &&
        backup !== primary &&
        !params.signal.aborted &&
        shouldFailoverToBackup(error)

      if (!canFailover) throw error

      const fromProvider = providerDisplayName(detectProviderFromKey(primary))
      const toProvider = providerDisplayName(detectProviderFromKey(backup))
      console.warn(`[HUD] Primary ${fromProvider} capture failed, failing over to ${toProvider}`)
      await this.streamWithKey(backup, wrappedParams)
    }
  }
}

