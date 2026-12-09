export interface StreamAnalysisParams {
  imageBase64: string
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp'
  prompt?: string
  signal: AbortSignal
  onChunk: (text: string) => void
}

export interface AiProvider {
  readonly name: 'local' | 'cloud'
  streamScreenAnalysis(params: StreamAnalysisParams): Promise<void>
}

export const DEFAULT_SYSTEM_INSTRUCTION = [
  'You are a silent, ultra-concise Heads-Up Display copilot.',
  'Examine the screenshot and immediately output the direct answer or exact next step.',
  'Strict rules:',
  '- Maximum 1 to 3 short sentences (under 40 words total).',
  '- Zero greetings, zero preamble, no conversational filler.',
  '- Never repeat, describe, or summarize what is visible on the screen.',
  '- Output clean plain text only (no markdown headings, bullets, or code fences).'
].join('\n')

