import { type StealthBookmarkTheme } from '@copilot/shared'
import { formatAiErrorMessage } from '../../ai'
import { DailyQuotaExhaustedError, formatWaitDuration } from '../rate-limit'

export const MAX_LOG_ENTRIES = 300
export const MAX_HISTORY_ENTRIES = 25
export const ABORT_ACCELERATOR = 'Escape'
export const CAPTURE_MAX_EDGE = 1920
/** Time for the AutoFill window to disappear before the screenshot is taken */
export const HIDE_SETTLE_MS = 250
/** Safety cap on how many screen sections a single full-page sweep will scroll through */
export const MAX_SCROLL_PASSES = 120
/** Scroll ~48% of display height (~55% of browser viewport in exact pixels) so ~45% overlap keeps every question intact */
export const VIEWPORT_SCROLL_FRACTION = 0.48
/** Wait after scrolling so smooth scroll animations and lazy webpage content finish painting */
export const SCROLL_SETTLE_MS = 400
/** Screen is considered unmoved only when BOTH mean RGB diff AND changed-pixel ratio are tiny */
export const END_OF_PAGE_MAD_THRESHOLD = 0.45
export const END_OF_PAGE_CHANGED_RATIO_THRESHOLD = 0.006
/** Max characters of accumulated page context kept across scroll passes */
export const MAX_PAGE_MEMORY_CHARS = 4500
/** Threshold above which a screen change while thinking means the user switched tabs/scrolled */
export const STALE_SCREEN_MAD_THRESHOLD = 4.5
export const STALE_SCREEN_CHANGED_RATIO_THRESHOLD = 0.12
/** Retry backoff delays (ms) when Gemini returns transient 503 overload */
export const OVERLOAD_RETRY_DELAYS_MS = [1500, 3000]

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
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

export const FALLBACK_FAST_MODEL = 'gemini-3.5-flash-lite'

export function engineTierLabel(model: string): string {
  const lower = model.toLowerCase()
  if (lower.includes('lite')) return 'Turbo Engine'
  if (lower.includes('pro')) return 'Precision Engine'
  return 'Deep Engine'
}

export interface StealthHudBridge {
  getTheme: () => StealthBookmarkTheme
  setTheme: (theme: StealthBookmarkTheme) => void
  isLocked: () => boolean
  toggleLock: () => boolean
  loadScript: (title: string, text: string) => void
}

export function describeError(error: unknown, model: string): string {
  const tier = engineTierLabel(model)
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  const resetIn = (at: number): string => formatWaitDuration(Math.max(0, (at - Date.now()) / 1000))
  if (error instanceof DailyQuotaExhaustedError) {
    return `Today's free AI allowance is used up. It comes back in ${resetIn(error.resetAt)}, and the work carries on then.`
  }
  const usedUpAt = (error as { dailyResetAt?: number } | null)?.dailyResetAt
  if (typeof usedUpAt === 'number' && usedUpAt > Date.now() && isTransientOverload(error)) {
    return `Part of today's free AI allowance is used up and the rest is busy right now. Try again in a few minutes; the allowance comes back in ${resetIn(usedUpAt)}.`
  }
  if ((error instanceof Error && error.name === 'TimeoutError') || lower.includes('timed out') || lower.includes('timeout')) {
    return `${tier} timed out — retry or switch solver profile under Settings → Advanced.`
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
    return 'API key was rejected — check your key under Settings → Advanced.'
  }
  if (lower.includes('404') || (lower.includes('model') && lower.includes('not found'))) {
    return `${tier} isn't available right now — switch solver profile under Settings → Advanced.`
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return `${tier} is overloaded right now — wait a moment and try again.`
  }
  if (lower.startsWith('input automation failed')) return raw
  return formatAiErrorMessage(error)
}

export function shortHudError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  if ((error instanceof Error && error.name === 'TimeoutError') || lower.includes('timed out') || lower.includes('timeout')) {
    return 'Timed out'
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return 'Overloaded'
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return 'Rate limit'
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('401')) {
    return 'Bad API key'
  }
  if (lower.includes('screen') && lower.includes('permission')) {
    return 'Need screen perm'
  }
  if (lower.includes('404') || (lower.includes('model') && lower.includes('not found'))) {
    return 'Engine error'
  }
  return 'Failed'
}

export function preview(value: string): string {
  const single = value.replace(/\s+/g, ' ')
  return single.length > 48 ? `"${single.slice(0, 45)}…"` : `"${single}"`
}

export function formatTeleprompterText(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n')
  // Slide-First Teleprompter Formatting: strip the top-level # Title, subtitle, and preamble
  // before the first "## Slide 1" / "## Segment 1" / "## Part 1" heading so the 152px Stealth
  // Bookmark HUD opens immediately on spoken words instead of truncating the document title.
  const firstCueMatch = text.match(/^#{1,6}\s+(?:slide|segment|part)\s+\d+\b/im)
  if (firstCueMatch && typeof firstCueMatch.index === 'number') {
    text = text.slice(firstCueMatch.index)
  } else {
    text = text
      .replace(/^\s*#\s+[^\n]+\n*/m, '')
      .replace(/^\s*(?:_[^_\n]+_|\*[^*\n]+\*)\s*\n*/m, '')
      .replace(/^\s*---+\s*\n*/m, '')
  }

  return text
    .replace(/^#{1,6}\s+(.+)$/gm, (_match, heading: string) => `[${heading.trim()}]`)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?;:]|$)/gm, '$1$2')
    .replace(/\*/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
