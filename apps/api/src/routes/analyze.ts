import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { GoogleGenAI } from '@google/genai'
import {
  AnalyzeScreenRequestSchema,
  PLAN_LIMITS,
  type AnalyzeStreamChunkEvent
} from '@copilot/shared'
import type { ApiConfig } from '../config/env.js'
import type { ApiEnv } from '../middleware/auth.js'
import type { UsageLimiter } from '../middleware/rate-limit.js'

const SYSTEM_PROMPTS: Record<'concise' | 'explain' | 'code', string> = {
  concise: [
    'You are a silent, ultra-concise Heads-Up Display copilot.',
    'Examine the screenshot and immediately output the direct answer or exact next step.',
    'Strict rules:',
    '- Maximum 1 to 3 short sentences (under 40 words total).',
    '- Zero greetings, zero preamble, no conversational filler.',
    '- Never repeat, describe, or summarize what is visible on the screen.',
    '- Output clean plain text only (no markdown headings, bullets, or code fences).'
  ].join('\n'),
  explain:
    'Examine the screenshot and give a concise, direct explanation in 2 to 4 plain-text sentences with zero filler.',
  code:
    'Examine the screenshot and output only the exact code fix or terminal command needed, with zero conversational filler.'
}

export function createAnalyzeRoutes(config: ApiConfig, limiter: UsageLimiter): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()
  let genaiClient: GoogleGenAI | null = null

  const getGemini = (): GoogleGenAI | null => {
    if (!config.geminiApiKey) return null
    if (!genaiClient) {
      genaiClient = new GoogleGenAI({ apiKey: config.geminiApiKey })
    }
    return genaiClient
  }

  router.post('/stream', async (c) => {
    const user = c.get('user')
    const client = getGemini()
    if (!client) {
      return c.text('Server GEMINI_API_KEY is not configured', 500)
    }

    const rawBody: unknown = await c.req.json().catch(() => null)
    const parsed = AnalyzeScreenRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return c.text('Invalid request payload', 400)
    }

    const quota = limiter.checkAndConsume(user.userId, user.plan)
    if (!quota.allowed) {
      return c.text(quota.reason, quota.status)
    }

    const { imageBase64, mimeType, prompt, mode } = parsed.data
    const planLimits = PLAN_LIMITS[user.plan]

    return streamSSE(c, async (stream) => {
      try {
        const responseStream = await client.models.generateContentStream({
          model: config.geminiModel,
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
            maxOutputTokens: planLimits.maxOutputTokens,
            systemInstruction: SYSTEM_PROMPTS[mode]
          }
        })

        for await (const chunk of responseStream) {
          if (chunk.text) {
            const payload: AnalyzeStreamChunkEvent = { text: chunk.text }
            await stream.writeSSE({ data: JSON.stringify(payload) })
          }
        }

        const donePayload: AnalyzeStreamChunkEvent = {
          done: true,
          usage: { remainingThisMonth: quota.remainingThisMonth }
        }
        await stream.writeSSE({ data: JSON.stringify(donePayload) })
        await stream.writeSSE({ data: '[DONE]' })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upstream Gemini error'
        const errPayload: AnalyzeStreamChunkEvent = { error: message }
        await stream.writeSSE({ data: JSON.stringify(errPayload) })
      }
    })
  })

  return router
}
