import { GoogleGenAI } from '@google/genai'
import { DEFAULT_SYSTEM_INSTRUCTION, type AiProvider, type StreamAnalysisParams } from './types'

export class LocalGeminiProvider implements AiProvider {
  readonly name = 'local' as const
  private client: GoogleGenAI | null = null

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {}

  private getClient(): GoogleGenAI {
    if (!this.apiKey) {
      throw new Error('Missing GEMINI_API_KEY in .env')
    }
    if (!this.client) {
      this.client = new GoogleGenAI({ apiKey: this.apiKey })
    }
    return this.client
  }

  async streamScreenAnalysis({
    imageBase64,
    mimeType = 'image/jpeg',
    prompt,
    signal,
    onChunk
  }: StreamAnalysisParams): Promise<void> {
    const client = this.getClient()

    const responseStream = await client.models.generateContentStream({
      model: this.model,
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
              text: prompt || 'Provide the direct answer or exact next action based on this screen.'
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

    for await (const chunk of responseStream) {
      if (signal.aborted) return
      if (chunk.text) {
        onChunk(chunk.text)
      }
    }
  }
}

