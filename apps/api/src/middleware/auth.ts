import type { MiddlewareHandler } from 'hono'
import type { PlanTier } from '@copilot/shared'
import type { ApiConfig } from '../config/env.js'

export interface AuthedUser {
  userId: string
  email: string
  plan: PlanTier
}

export interface ApiEnv {
  Variables: {
    user: AuthedUser
  }
}

export function createAuthMiddleware(config: ApiConfig): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const authHeader = c.req.header('authorization')
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''

    // Local development bypass so desktop `HUD_MODE=cloud` can be tested before Supabase is wired
    if (!token && config.devBypassAuth && !config.supabaseUrl) {
      c.set('user', {
        userId: 'dev-local-user',
        email: 'dev@localhost',
        plan: 'pro'
      })
      return next()
    }

    if (!token) {
      return c.text('Missing Bearer token', 401)
    }

    if (config.proxyStaticTokens.length > 0 && config.proxyStaticTokens.includes(token)) {
      const prefix = token.startsWith('afd_test_') ? 'beta-test' : 'beta-live'
      c.set('user', {
        userId: `${prefix}-${token.slice(-8)}`,
        email: `${prefix}@autofilldesk.local`,
        plan: 'pro'
      })
      return next()
    }

    if (config.supabaseUrl && config.supabaseServiceRoleKey) {
      const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: config.supabaseServiceRoleKey
        }
      })

      if (!userRes.ok) {
        return c.text('Invalid or expired session token', 401)
      }

      const supabaseUser = (await userRes.json()) as { id: string; email?: string }
      // Look up user plan from public.profiles in production; defaults to 'free' until wired
      c.set('user', {
        userId: supabaseUser.id,
        email: supabaseUser.email ?? 'user@unknown',
        plan: 'pro'
      })
      return next()
    }

    if (config.devBypassAuth) {
      c.set('user', {
        userId: 'dev-token-user',
        email: 'dev@localhost',
        plan: 'pro'
      })
      return next()
    }

    return c.text('Auth provider not configured', 500)
  }
}
