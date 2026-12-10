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

/**
 * Dropped connections (Wi-Fi blip, DNS hiccup, reset socket): temporary by nature, so they're
 * retried with a longer backoff instead of failing the task on the first try.
 */
export function isTransientNetworkError(error: unknown): boolean {
  const parts: string[] = []
  let cur: unknown = error
  for (let depth = 0; cur && depth < 3; depth++) {
    parts.push(cur instanceof Error ? `${cur.message} ${(cur as { code?: string }).code ?? ''}` : String(cur))
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : undefined
  }
  const lower = parts.join(' ').toLowerCase()
  return /fetch failed|network ?error|econnreset|enotfound|econnrefused|etimedout|eai_again|enetunreach|enetdown|ehostunreach|socket hang up|other side closed|und_err_socket|network is unreachable|err_internet_disconnected|err_network_changed/.test(lower)
}

const NETWORK_RETRY_DELAYS_MS = [4_000, 10_000, 20_000, 30_000, 30_000, 30_000]
/** "High demand" 503s usually clear within a minute or two: wait it out instead of failing. */
const OVERLOAD_RETRY_DELAYS_MS = [2_000, 6_000, 15_000, 30_000, 45_000, 60_000]
/** Retries allowed for transient failures (overload / dropped connection) before a task fails. */
export const MAX_TRANSIENT_RETRIES = OVERLOAD_RETRY_DELAYS_MS.length

/** Backoff before retrying a transient failure: escalating, longer for dropped connections. */
export function transientRetryDelayMs(error: unknown, attempt: number): number {
  const n = Math.max(1, attempt)
  const table = isTransientNetworkError(error) ? NETWORK_RETRY_DELAYS_MS : OVERLOAD_RETRY_DELAYS_MS
  return table[Math.min(n, table.length) - 1]
}

export function isTransientOverload(error: unknown): boolean {
  const lower = (error instanceof Error ? error.message : String(error)).toLowerCase()
  if (isTransientNetworkError(error)) return true
  return (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  )
}

// ── Daily caps (free tiers: a fixed number of requests per model per day) ──────
//
// A daily cap is not a short rate window: retrying in 15–95 s can never succeed, so the old loops
// sat on "resuming in Ns" countdowns until they gave up. Each model a key has used up for the day
// is remembered and skipped (no wasted request); only when every model on every key is used up
// does a call fail, with DailyQuotaExhaustedError carrying the real reset time, and the wait loops
// then pause until that time instead of retrying blindly.

/** True for a provider's per-day request cap (e.g. Gemini "…requests per day limit exceeded"). */
export function isDailyQuotaError(error: unknown): boolean {
  if (error instanceof DailyQuotaExhaustedError) return true
  const raw = error instanceof Error ? error.message : String(error)
  return /per\s*day|perday|daily\s+(?:limit|quota)|requests?\s+per\s+day/i.test(raw)
}

/**
 * The provider's own "retry in …" hint, in ms. Understands "15h26m52.8s", "3m10s", "38.4s" and
 * `"retryDelay":"55612s"`; null when none is given.
 */
export function parseRetryDelayMs(error: unknown): number | null {
  const raw = error instanceof Error ? error.message : String(error)
  const hms = raw.match(/retry\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[hms]\s*){1,3})/i)
  if (hms) {
    let ms = 0
    for (const m of hms[1].matchAll(/(\d+(?:\.\d+)?)\s*([hms])/gi)) {
      const n = Number(m[1])
      ms += n * (m[2].toLowerCase() === 'h' ? 3_600_000 : m[2].toLowerCase() === 'm' ? 60_000 : 1000)
    }
    if (ms > 0) return Math.ceil(ms)
  }
  const plain = raw.match(/retrydelay["':\s]+(\d+(?:\.\d+)?)\s*s/i) || raw.match(/wait\s+(\d+(?:\.\d+)?)\s*seconds?/i)
  if (plain) {
    const n = Number(plain[1])
    if (Number.isFinite(n) && n > 0) return Math.ceil(n * 1000)
  }
  return null
}

/** Next midnight in US Pacific time (when Gemini's free daily quotas reset), as epoch ms. */
export function nextPacificMidnightMs(now = Date.now()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(new Date(now))
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value || 0)
  const elapsed = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000
  return now - elapsed + 86_400_000
}

export class DailyQuotaExhaustedError extends Error {
  readonly resetAt: number
  constructor(resetAt: number, detail = '') {
    super(
      `Daily free AI quota used up on every available model and key — resets ${new Date(resetAt).toISOString()}${detail ? ` (${detail})` : ''}`
    )
    this.name = 'DailyQuotaExhaustedError'
    this.resetAt = resetAt
  }
}

const dailyExhaustedUntil = new Map<string, number>()
const dailyKey = (provider: string, apiKey: string, model: string): string =>
  `${(provider || '').trim().toLowerCase()}:${keyFingerprint(apiKey)}:${model}`

/** Remembers that `model` on this key is used up for the day; returns when it resets. */
export function markModelDailyExhausted(provider: string, apiKey: string, model: string, error: unknown): number {
  const hinted = parseRetryDelayMs(error)
  // Trust the provider's hint when it is a real daily horizon; otherwise the next quota day.
  const resetAt = hinted && hinted > 10 * 60_000 ? Date.now() + hinted : nextPacificMidnightMs()
  dailyExhaustedUntil.set(dailyKey(provider, apiKey, model), resetAt)
  return resetAt
}

/** When `model` on this key comes back (epoch ms), or 0 if it isn't used up. */
export function modelDailyExhaustedUntil(provider: string, apiKey: string, model: string): number {
  const k = dailyKey(provider, apiKey, model)
  const until = dailyExhaustedUntil.get(k) ?? 0
  if (until && until <= Date.now()) {
    dailyExhaustedUntil.delete(k)
    return 0
  }
  return until
}

/** "42s", "3m 05s", "8h 12m": a pause length a student can read at a glance. */
export function formatWaitDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 90) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

/**
 * Extracts an explicit retry delay from API error text if provided (e.g. "retry in 38.4s"
 * or `retryDelay":"42s"`), otherwise uses an escalating cooldown window. When every model and key
 * is used up for the day, the pause lasts until the quota resets (pause & resume, never cancel).
 */
export function computeRateLimitWaitMs(error: unknown, attemptIndex: number): number {
  if (error instanceof DailyQuotaExhaustedError) {
    return Math.max(60_000, error.resetAt - Date.now() + 5_000)
  }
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

/**
 * Runs `call`, and when every model/key the router can try is rate-limited, PAUSES (abortable
 * countdown, honoring any server-provided retry delay) and resumes instead of failing. Transient
 * overloads (503/timeouts) get short backoff retries. Any other error is rethrown unchanged.
 * New LLM call sites should use this rather than hand-rolling the loop.
 */
export async function withRateLimitPause<T>(
  call: () => Promise<T>,
  signal: AbortSignal,
  options: {
    onWait?: (remainingSec: number, attempt: number, maxAttempts: number) => void
    maxWaits?: number
    maxOverloadRetries?: number
    /** Override the wait schedule (tests); defaults to computeRateLimitWaitMs. */
    computeWaitMs?: (error: unknown, attemptIndex: number) => number
  } = {}
): Promise<T> {
  const maxWaits = options.maxWaits ?? MAX_RATE_LIMIT_WAITS
  const maxOverloadRetries = options.maxOverloadRetries ?? MAX_TRANSIENT_RETRIES
  let rateLimitWaits = 0
  let overloadRetries = 0
  for (;;) {
    try {
      return await call()
    } catch (error) {
      if (signal.aborted) throw error
      if (isRateLimitError(error) && rateLimitWaits < maxWaits) {
        const waitMs = (options.computeWaitMs ?? computeRateLimitWaitMs)(error, rateLimitWaits++)
        const attempt = rateLimitWaits
        await waitWithCountdown(waitMs, signal, (sec) => options.onWait?.(sec, attempt, maxWaits))
        if (signal.aborted) throw error
        continue
      }
      if (isTransientOverload(error) && overloadRetries < maxOverloadRetries) {
        overloadRetries += 1
        await waitWithCountdown(transientRetryDelayMs(error, overloadRetries), signal)
        if (signal.aborted) throw error
        continue
      }
      throw error
    }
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

