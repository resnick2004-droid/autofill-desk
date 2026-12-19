import type { AppConfig } from '../../config/env'
import type { AuthService } from '../auth'
import { CloudProxyProvider } from './cloud-proxy'
import { LocalGeminiProvider, type ResolvedApiKeys } from './local-gemini'
import type { AiProvider } from './types'

export { type AiProvider, type StreamAnalysisParams } from './types'
export { type ResolvedApiKeys } from './local-gemini'

export function createAiProvider(
  config: AppConfig,
  authService: AuthService,
  getApiKeys?: () => ResolvedApiKeys
): AiProvider {
  if (config.mode === 'cloud') {
    return new CloudProxyProvider(config.apiBaseUrl, authService)
  }
  return new LocalGeminiProvider(config.geminiApiKey, config.geminiModel, getApiKeys)
}

export function formatAiErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()

  if (
    lower.includes('missing api key') ||
    lower.includes('missing gemini_api_key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('authentication') ||
    lower.includes('unauthorized') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return 'Add or check your API key in Settings → Advanced'
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return 'Rate limit — retry shortly'
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout')
  ) {
    return 'Network error'
  }
  if (lower.includes('screen') && lower.includes('permission')) {
    return 'Enable Screen Recording'
  }

  const singleLine = raw.replace(/\s+/g, ' ').trim()
  return singleLine.length > 90 ? `${singleLine.slice(0, 87)}...` : singleLine || 'Request failed.'
}

