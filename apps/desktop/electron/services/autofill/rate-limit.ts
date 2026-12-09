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

