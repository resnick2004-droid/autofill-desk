import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { PLAN_LIMITS, type UserEntitlement } from '@copilot/shared'
import { loadApiConfig } from './config/env.js'
import { createAuthMiddleware, type ApiEnv } from './middleware/auth.js'
import { UsageLimiter } from './middleware/rate-limit.js'
import { createAnalyzeRoutes } from './routes/analyze.js'
import { createBillingRoutes } from './routes/billing.js'

const config = loadApiConfig()
const limiter = new UsageLimiter()

const app = new Hono<ApiEnv>()

app.use('*', cors())

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'copilot-api',
    model: config.geminiModel,
    geminiConfigured: Boolean(config.geminiApiKey),
    authMode: config.supabaseUrl ? 'supabase' : 'dev-bypass'
  })
)

// Public billing webhook endpoint (verified by HMAC signature)
app.route('/v1/webhooks', createBillingRoutes(config))

// Authenticated v1 endpoints
app.use('/v1/me', createAuthMiddleware(config))
app.use('/v1/analyze/*', createAuthMiddleware(config))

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

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[API] Streaming Gemini proxy running at http://localhost:${info.port}`)
  if (!config.geminiApiKey) {
    console.warn('[API] GEMINI_API_KEY is missing in .env — /v1/analyze/stream will return 500.')
  }
})
