import { fileURLToPath } from 'url'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { PLAN_LIMITS, type UserEntitlement } from '@copilot/shared'
import { loadApiConfig, type ApiConfig } from './config/env.js'
import { createAuthMiddleware, type ApiEnv } from './middleware/auth.js'
import { UsageLimiter } from './middleware/rate-limit.js'
import { createAnalyzeRoutes } from './routes/analyze.js'
import { createBillingRoutes } from './routes/billing.js'
import { createStructuredLlmRoutes, type StructuredRoutesOptions } from './routes/structured-llm.js'

export function createApiApp(
  config: ApiConfig = loadApiConfig(),
  structuredOpts: StructuredRoutesOptions = {}
): Hono<ApiEnv> {
  const limiter = new UsageLimiter()
  const app = new Hono<ApiEnv>()

  app.use('*', cors())

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'copilot-api',
      model: config.geminiModel,
      geminiConfigured: Boolean(config.geminiApiKey),
      structuredProxyConfigured: Boolean(
        config.anthropicApiKey || config.openrouterApiKey || config.openaiApiKey || config.geminiApiKey
      ),
      authMode: config.supabaseUrl ? 'supabase' : config.proxyStaticTokens.length > 0 ? 'static-tokens' : 'dev-bypass'
    })
  )

  // Public billing webhook endpoint (verified by HMAC signature)
  app.route('/v1/webhooks', createBillingRoutes(config))

  // Authenticated v1 endpoints
  app.use('/v1/me', createAuthMiddleware(config))
  app.use('/v1/analyze/*', createAuthMiddleware(config))
  app.use('/v1/llm/*', createAuthMiddleware(config))

  app.get('/v1/me', (c) => {
    const user = c.get('user')
    const limits = PLAN_LIMITS[user.plan]
    const entitlement: UserEntitlement = {
      userId: user.userId,
      email: user.email,
      plan: user.plan,
      status: 'active',
      capturesUsedThisMonth: limiter.getMonthlyUsed(user.userId),
      capturesLimitThisMonth: limits.monthlyCaptures
    }
    return c.json(entitlement)
  })

  app.route('/v1/analyze', createAnalyzeRoutes(config, limiter))
  app.route('/v1/llm', createStructuredLlmRoutes(config, structuredOpts))

  return app
}

const isDirectEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isDirectEntry) {
  const config = loadApiConfig()
  const app = createApiApp(config)
  serve({ fetch: app.fetch, port: config.port }, (info) => {
    console.log(`[API] AutoFill Desk proxy running at http://localhost:${info.port}`)
    if (!config.geminiApiKey && !config.anthropicApiKey && !config.openaiApiKey && !config.openrouterApiKey) {
      console.warn('[API] No upstream LLM API key configured — /v1/llm/structured will return 503.')
    }
  })
}
