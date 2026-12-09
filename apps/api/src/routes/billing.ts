import { createHmac, timingSafeEqual } from 'crypto'
import { Hono } from 'hono'
import type { ApiConfig } from '../config/env.js'

function verifySignature(payload: string, signatureHeader: string | undefined, secret: string): boolean {
  if (!secret || !signatureHeader) return false
  const expected = createHmac('sha256', secret).update(payload).digest('hex')
  const a = Buffer.from(signatureHeader.replace(/^sha256=/, ''), 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Webhook receiver scaffold for Polar.sh / Lemon Squeezy subscription lifecycle events.
 * Wire the parsed events to update `public.subscriptions` and `public.profiles.plan` in Supabase.
 */
export function createBillingRoutes(config: ApiConfig): Hono {
  const router = new Hono()

  router.post('/billing', async (c) => {
    const rawBody = await c.req.text()
    const signature = c.req.header('x-signature') || c.req.header('webhook-signature')

    if (config.billingWebhookSecret && !verifySignature(rawBody, signature, config.billingWebhookSecret)) {
      return c.text('Invalid webhook signature', 401)
    }

    let event: { type?: string; event_name?: string; data?: unknown } = {}
    try {
      event = JSON.parse(rawBody) as typeof event
    } catch {
      return c.text('Malformed JSON', 400)
    }

    const eventType = event.type || event.event_name || 'unknown'
    console.log(`[API] Billing webhook received: ${eventType}`)

    // TODO: Upsert into Supabase `subscriptions` & `profiles` tables based on eventType
    return c.json({ received: true, eventType })
  })

  return router
}
