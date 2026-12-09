import { existsSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'

const currentDir = dirname(fileURLToPath(import.meta.url))

export interface ApiConfig {
  port: number
  geminiApiKey: string
  geminiModel: string
  devBypassAuth: boolean
  supabaseUrl: string
  supabaseServiceRoleKey: string
  billingWebhookSecret: string
}

export function loadApiConfig(): ApiConfig {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(currentDir, '../../../../.env'),
    resolve(currentDir, '../../../.env')
  ]

  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      dotenv.config({ path: envPath, override: true })
      break
    }
  }

  return {
    port: Number(process.env.API_PORT || 8787),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
    devBypassAuth: process.env.API_DEV_BYPASS_AUTH !== 'false',
    supabaseUrl: process.env.SUPABASE_URL?.trim() || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
    billingWebhookSecret: process.env.BILLING_WEBHOOK_SECRET?.trim() || ''
  }
}
