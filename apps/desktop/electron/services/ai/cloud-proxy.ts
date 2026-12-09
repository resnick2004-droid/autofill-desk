import type { AnalyzeStreamChunkEvent } from '@copilot/shared'
import type { AuthService } from '../auth'
import type { AiProvider, StreamAnalysisParams } from './types'

export class CloudProxyProvider implements AiProvider {
  readonly name = 'cloud' as const

  constructor(
    private readonly apiBaseUrl: string,
    private readonly authService: AuthService
  ) {}

  async streamScreenAnalysis({
    imageBase64,
    mimeType = 'image/jpeg',
    prompt,
    signal,
    onChunk
  }: StreamAnalysisParams): Promise<void> {
    const token = this.authService.getAccessToken()

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    const res = await fetch(`${this.apiBaseUrl}/v1/analyze/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64,
        mimeType,
        prompt,
        mode: 'concise'
      }),
      signal
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      if (res.status === 401) {
        throw new Error('Sign in required to use Cloud Copilot')
      }
      if (res.status === 402 || res.status === 429) {
        throw new Error(errText || 'Usage limit reached — upgrade or retry shortly')
      }
      throw new Error(errText || `API error (${res.status})`)
    }

    if (!res.body) {
      throw new Error('Empty stream response from API')
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done || signal.aborted) break

      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() ?? ''

      for (const rawEvent of events) {
        const dataLine = rawEvent
          .split('\n')
          .find((line) => line.startsWith('data:'))
          ?.slice(5)
          .trim()

        if (!dataLine || dataLine === '[DONE]') continue

        const parsed = JSON.parse(dataLine) as AnalyzeStreamChunkEvent
        if (parsed.error) {
          throw new Error(parsed.error)
        }
        if (parsed.text) {
          onChunk(parsed.text)
        }
      }
    }
  }
}

