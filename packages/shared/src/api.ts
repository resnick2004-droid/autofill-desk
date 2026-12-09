import { z } from 'zod'
import type { PlanTier } from './ipc.js'

export const PLAN_LIMITS: Record<
  PlanTier,
  {
    name: string
    monthlyPriceUsd: number
    monthlyCaptures: number
    requestsPerMinute: number
    maxOutputTokens: number
  }
> = {
  free: {
    name: 'Starter Trial',
    monthlyPriceUsd: 0,
    monthlyCaptures: 30,
    requestsPerMinute: 4,
    maxOutputTokens: 150
  },
  pro: {
    name: 'Pro',
    monthlyPriceUsd: 15,
    monthlyCaptures: 1500,
    requestsPerMinute: 15,
    maxOutputTokens: 180
  },
  power: {
    name: 'Power',
    monthlyPriceUsd: 29,
    monthlyCaptures: 5000,
    requestsPerMinute: 30,
    maxOutputTokens: 250
  }
}

export const AnalyzeScreenRequestSchema = z.object({
  imageBase64: z.string().min(64).max(2_500_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).default('image/jpeg'),
  prompt: z.string().max(600).optional(),
  mode: z.enum(['concise', 'explain', 'code']).default('concise')
})

export type AnalyzeScreenRequest = z.infer<typeof AnalyzeScreenRequestSchema>

export interface AnalyzeStreamChunkEvent {
  text?: string
  error?: string
  done?: boolean
  usage?: {
    remainingThisMonth: number
  }
}

export interface UserEntitlement {
  userId: string
  email: string
  plan: PlanTier
  status: 'active' | 'trialing' | 'past_due' | 'canceled'
  capturesUsedThisMonth: number
  capturesLimitThisMonth: number
}
