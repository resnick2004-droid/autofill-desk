import { existsSync } from 'fs'
import { resolve } from 'path'
import dotenv from 'dotenv'
import { app } from 'electron'
import type { HudMode } from '@copilot/shared'

export interface AppConfig {
  mode: HudMode
  geminiApiKey: string
  geminiModel: string
  apiBaseUrl: string
  webAppUrl: string
  protocolScheme: string
}

export function loadAppConfig(): AppConfig {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(app.getAppPath(), '.env'),
    resolve(app.getAppPath(), '../../.env'),
    resolve(__dirname, '../../.env'),
    resolve(__dirname, '../../../../.env')
  ]

  const skipEnvOverride = !app.isPackaged && process.env.MOCK_SOLVER === '1'
  if (!skipEnvOverride) {
    for (const envPath of candidates) {
      if (existsSync(envPath)) {
        dotenv.config({ path: envPath, override: true })
        break
      }
    }
  }

  const rawMode = process.env.HUD_MODE?.trim().toLowerCase()
  const mode: HudMode = rawMode === 'cloud' ? 'cloud' : 'local'

  return {
    mode,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
    apiBaseUrl: (process.env.API_BASE_URL?.trim() || 'http://localhost:8787').replace(/\/+$/, ''),
    webAppUrl: (process.env.WEB_APP_URL?.trim() || 'http://localhost:5174').replace(/\/+$/, ''),
    protocolScheme: 'hudcopilot'
  }
}

