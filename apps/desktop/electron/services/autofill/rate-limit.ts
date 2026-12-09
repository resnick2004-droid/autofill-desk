/**
 * Shared rate-limit & transient-overload detection + abortable countdown wait.
 * Keeps tasks paused cleanly in place until the API rate window resets instead of
 * cancelling or skipping to the next step.
 */

const RATE_LIMIT_FALLBACK_DELAYS_MS = [15_000, 25_000, 40_000, 60_000, 60_000, 60_000]
export const MAX_RATE_LIMIT_WAITS = RATE_LIMIT_FALLBACK_DELAYS_MS.length

export function isRateLimitError(error: unknown): boolean {
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase()
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) return false
  return (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota')
  )
}

export function isTransientOverload(error: unknown): boolean {
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  )
}

/**
 * Extracts an explicit retry delay from API error text if provided (e.g. "retry in 38.4s"
 * or `retryDelay":"42s"`), otherwise uses an escalating cooldown window.
 */
export function computeRateLimitWaitMs(error: unknown, attemptIndex: number): number {
  const raw = error instanceof Error ? error.message : String(error)
  const patterns = [
    /retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i,
    /retrydelay["':\s]+(\d+(?:\.\d+)?)\s*s/i,
    /retry\s+after\s+(\d+(?:\.\d+)?)\s*s/i,
    /wait\s+(\d+(?:\.\d+)?)\s*seconds?/i
  ]
  for (const re of patterns) {
    const match = raw.match(re)
    if (match) {
      const parsedSec = Math.ceil(Number(match[1])) + 2
      if (Number.isFinite(parsedSec) && parsedSec > 0) {
        return Math.max(6_000, Math.min(95_000, parsedSec * 1000))
      }
    }
  }
  const idx = Math.min(attemptIndex, RATE_LIMIT_FALLBACK_DELAYS_MS.length - 1)
  return RATE_LIMIT_FALLBACK_DELAYS_MS[idx]
}

/**
 * Sleeps for `totalMs` while emitting a 1-second live countdown via `onTick(remainingSec)`.
 * Aborts immediately if `signal` fires (Stop / Skip Task).
 */
export async function waitWithCountdown(
  totalMs: number,
  signal: AbortSignal,
  onTick?: (remainingSec: number) => void
): Promise<void> {
  if (signal.aborted || totalMs <= 0) return
  const endAt = Date.now() + totalMs

  while (!signal.aborted) {
    const remainingMs = endAt - Date.now()
    if (remainingMs <= 0) return
    onTick?.(Math.max(1, Math.ceil(remainingMs / 1000)))
    const stepMs = Math.min(1000, remainingMs)
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve()
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, stepMs)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
}

// ── Adaptive RPM Pacer & Shared Provider Cooldown Tracker ────────────────────

const ROLLING_WINDOW_MS = 60_000
const RECENT_RATE_LIMIT_WINDOW_MS = 90_000

interface ProviderCooldownState {
  cooldownUntil: number
  lastRateLimitAt: number
}

const providerCooldowns = new Map<string, ProviderCooldownState>()
const providerRequestTimestamps = new Map<string, number[]>()

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Returns a safe, non-secret fingerprint for an API key (length + FNV-1a 32-bit hash).
 * Never returns raw key characters.
 */
export function keyFingerprint(apiKey: string): string {
  const normalized = (apiKey || '').trim()
  let hash = 2166136261
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `len${normalized.length}_${(hash >>> 0).toString(16)}`
}

function pacerBucketKey(provider: string, apiKey: string): string {
  return `${(provider || '').trim().toLowerCase()}:${keyFingerprint(apiKey)}`
}

/**
 * Records an active rate-limit cooldown window and recent 429 timestamp for a `provider:fp` bucket.
 */
export function recordProviderRateLimit(provider: string, apiKey: string, cooldownMs: number): void {
  const key = pacerBucketKey(provider, apiKey)
  const now = Date.now()
  const safeCooldownMs = Number.isFinite(cooldownMs) && cooldownMs > 0 ? cooldownMs : 0
  const prev = providerCooldowns.get(key)
  providerCooldowns.set(key, {
    cooldownUntil: Math.max(prev?.cooldownUntil ?? 0, now + safeCooldownMs),
    lastRateLimitAt: now
  })
}

/**
 * Returns remaining active cooldown milliseconds (> 0 if cooling down, else 0).
 */
export function getProviderCooldownRemainingMs(provider: string, apiKey: string): number {
  const state = providerCooldowns.get(pacerBucketKey(provider, apiKey))
  if (!state) return 0
  const remaining = state.cooldownUntil - Date.now()
  return remaining > 0 ? remaining : 0
}

/**
 * Adaptive abortable RPM pacer per `provider:fp` bucket.
 * - Gemini: first 3 requests in a 60s rolling window have 0 delay; subsequent calls enforce
 *   1800ms minimum spacing (widening to 4500ms if a 429 occurred within the last 90s).
 * - Other providers: first 6 burst requests have 0 delay; subsequent calls enforce
 *   350ms minimum spacing (widening to 2500ms if a 429 occurred within the last 90s).
 */
export async function paceRequestForKey(
  provider: string,
  apiKey: string,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) return

  const normalizedProvider = (provider || '').trim().toLowerCase()
  const key = pacerBucketKey(normalizedProvider, apiKey)
  const now = Date.now()

  const existing = providerRequestTimestamps.get(key) ?? []
  const recent = existing.filter((ts) => ts > now - ROLLING_WINDOW_MS)

  const isGemini = normalizedProvider === 'gemini'
  const burstLimit = isGemini ? 3 : 6
  const cooldownState = providerCooldowns.get(key)
  const hadRecentRateLimit = Boolean(
    cooldownState && now - cooldownState.lastRateLimitAt < RECENT_RATE_LIMIT_WINDOW_MS
  )
  const minSpacingMs = isGemini
    ? hadRecentRateLimit
      ? 4500
      : 1800
    : hadRecentRateLimit
      ? 2500
      : 350

  if (recent.length < burstLimit) {
    recent.push(now)
    providerRequestTimestamps.set(key, recent)
    return
  }

  const lastTs = recent[recent.length - 1]
  const scheduledAt = Math.max(now, lastTs + minSpacingMs)
  const waitMs = scheduledAt - now

  recent.push(scheduledAt)
  providerRequestTimestamps.set(key, recent)

  if (waitMs > 0) {
    await sleepAbortable(waitMs, signal)
    const afterNow = Date.now()
    const current = providerRequestTimestamps.get(key)
    if (!current) return
    if (signal.aborted) {
      const idx = current.lastIndexOf(scheduledAt)
      if (idx >= 0) current.splice(idx, 1)
    }
    const pruned = current.filter((ts) => ts > afterNow - ROLLING_WINDOW_MS)
    if (pruned.length > 0) {
      providerRequestTimestamps.set(key, pruned)
    } else {
      providerRequestTimestamps.delete(key)
    }
  }
}

/**
 * Clears all in-memory pacer and cooldown state for deterministic unit tests.
 */
export function resetRateLimitPacerForTests(): void {
  providerCooldowns.clear()
  providerRequestTimestamps.clear()
}

