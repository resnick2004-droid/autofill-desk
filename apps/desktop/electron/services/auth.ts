import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, safeStorage, shell } from 'electron'
import type { AuthStatusPayload, PlanTier } from '@copilot/shared'
import type { AppConfig } from '../config/env'

interface StoredSession {
  accessToken: string
  email?: string
  plan?: PlanTier
}

/**
 * Manages desktop session tokens encrypted at rest via Electron's OS keychain wrapper
 * (`safeStorage`) and handles `hudcopilot://auth/callback` browser OAuth handoffs.
 */
export class AuthService {
  private session: StoredSession | null = null

  constructor(private readonly config: AppConfig) {}

  private getTokenPath(): string {
    return join(app.getPath('userData'), 'session.enc')
  }

  loadSession(): void {
    try {
      const tokenPath = this.getTokenPath()
      if (!existsSync(tokenPath)) return
      const raw = readFileSync(tokenPath)
      const json = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(raw)
        : raw.toString('utf8')
      const parsed = JSON.parse(json) as Partial<StoredSession>
      if (typeof parsed.accessToken === 'string' && parsed.accessToken.length > 0) {
        this.session = {
          accessToken: parsed.accessToken,
          email: parsed.email,
          plan: parsed.plan
        }
      }
    } catch {
      this.session = null
    }
  }

  saveSession(session: StoredSession): void {
    this.session = session
    try {
      const payload = JSON.stringify(session)
      const data = safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(payload)
        : Buffer.from(payload, 'utf8')
      writeFileSync(this.getTokenPath(), data)
    } catch {
      // Non-fatal in restricted environments
    }
  }

  clearSession(): void {
    this.session = null
    try {
      const tokenPath = this.getTokenPath()
      if (existsSync(tokenPath)) unlinkSync(tokenPath)
    } catch {
      // Ignore cleanup errors
    }
  }

  getAccessToken(): string | null {
    return this.session?.accessToken ?? null
  }

  getStatus(): AuthStatusPayload {
    return {
      mode: this.config.mode,
      authenticated: Boolean(this.session?.accessToken),
      email: this.session?.email,
      plan: this.session?.plan
    }
  }

  async openBrowserSignIn(): Promise<void> {
    const url = `${this.config.webAppUrl}/login?source=desktop&redirect=${encodeURIComponent(
      `${this.config.protocolScheme}://auth/callback`
    )}`
    await shell.openExternal(url)
  }

  /**
   * Handles deep links like `hudcopilot://auth/callback?token=...&email=...`
   */
  handleProtocolUrl(rawUrl: string): boolean {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== `${this.config.protocolScheme}:`) return false
      if (parsed.hostname !== 'auth' || parsed.pathname !== '/callback') return false

      const token = parsed.searchParams.get('token')?.trim()
      if (!token) return false

      const email = parsed.searchParams.get('email')?.trim() || undefined
      this.saveSession({ accessToken: token, email })
      console.log('[HUD] Desktop session updated via browser callback')
      return true
    } catch {
      return false
    }
  }
}

