import { existsSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'

const currentDir = dirname(fileURLToPath(import.meta.url))

export type ProxyUpstreamProvider = 'auto' | 'anthropic' | 'openai' | 'openrouter' | 'gemini'

export interface ApiConfig {
  port: number
  geminiApiKey: string
  geminiModel: string
  anthropicApiKey: string
  openaiApiKey: string
  openrouterApiKey: string
  proxyUpstreamProvider: ProxyUpstreamProvider
  proxyModelFast: string
  proxyModelDeep: string
  proxyModelWriter: string
  proxyRpmLimit: number
  proxyDailyTokenCap: number
  proxyDailyUsdCap: number
  /** Optional comma-separated list of allowed afd_live_/afd_test_ static keys for beta testers. */
  proxyStaticTokens: string[]
  /** Optional base URL overrides (for local mock upstream tests or custom gateways). */
  upstreamBaseUrls?: Partial<Record<'gemini' | 'anthropic' | 'openai' | 'openrouter', string>>
  devBypassAuth: boolean
  supabaseUrl: string
  supabaseServiceRoleKey: string
  billingWebhookSecret: string
}

function parseProvider(raw: string | undefined): ProxyUpstreamProvider {
  const v = (raw || '').trim().toLowerCase()
  if (v === 'anthropic' || v === 'openai' || v === 'openrouter' || v === 'gemini') return v
  return 'auto'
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
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() || '',
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() || '',
    openrouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || '',
    proxyUpstreamProvider: parseProvider(process.env.PROXY_UPSTREAM_PROVIDER),
    proxyModelFast: process.env.PROXY_MODEL_FAST?.trim() || '',
    proxyModelDeep: process.env.PROXY_MODEL_DEEP?.trim() || '',
    proxyModelWriter: process.env.PROXY_MODEL_WRITER?.trim() || '',
    proxyRpmLimit: Math.max(1, Number(process.env.PROXY_RPM_LIMIT || 30)),
    proxyDailyTokenCap: Math.max(10_000, Number(process.env.PROXY_DAILY_TOKEN_CAP || 1_500_000)),
    proxyDailyUsdCap: Math.max(0.05, Number(process.env.PROXY_DAILY_USD_CAP || 2.5)),
    proxyStaticTokens: (process.env.PROXY_STATIC_TOKENS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    devBypassAuth: process.env.API_DEV_BYPASS_AUTH !== 'false',
    supabaseUrl: process.env.SUPABASE_URL?.trim() || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
    billingWebhookSecret: process.env.BILLING_WEBHOOK_SECRET?.trim() || ''
  }
}
