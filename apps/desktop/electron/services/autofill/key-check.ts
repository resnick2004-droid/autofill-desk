import {
  classifyLlmError,
  generateStructuredJson,
  type LlmJsonRequest,
  type LlmJsonResponse
} from './llm-router'

/**
 * The first-run "does my key work?" test: one tiny model call with the pasted key. Every message is
 * fixed text in a student's words; nothing from the provider's error (which can echo the key) is
 * ever copied into a message. The router still writes its own redacted provider-error line to the
 * activity log for a failed call; that line has the key prefixes masked.
 */

export interface AiKeyCheck {
  /** The student's words for the result */
  message: string
  /** The key reached the AI and was accepted: keep it */
  accepted: boolean
  /** The call itself went through (false for a key the AI accepted but has no allowance left today) */
  works: boolean
}

/** Google's free key page: the one free provider the app sends first-time students to. */
export const FREE_KEY_PAGE_URL = 'https://aistudio.google.com/apikey'

export const KEY_CHECK_TIMEOUT_MS = 20_000

const NOT_A_KEY = 'That doesn’t look like a key. Copy the whole key from the key page and paste it again.'
const REFUSED = 'The AI turned that key down. Check that you copied all of it, then paste it again.'
const USED_UP = 'The key is real, but its free allowance for today is used up. It is saved and works again tomorrow.'
const SLOW_DOWN = 'The key is real and saved, but the AI asked the app to slow down. Try again in a minute.'
const OFFLINE = 'The app could not reach the AI. Check your internet connection, then try again.'
const OTHER = 'The test did not work. Try again, or paste a different key.'
const WORKS = 'It works. The AI answered, and your key is saved on this computer.'

/** A key has no spaces, and every provider's is well over 20 characters. */
export function looksLikeKey(raw: string): boolean {
  const k = raw.trim()
  return k.length >= 20 && !/\s/.test(k)
}

function wasRefused(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err)
  return /\b401\b|\b403\b|api[_ ]key[_ ]invalid|api key not valid|invalid[_ ]api[_ ]key|incorrect api key|unauthori[sz]ed|permission[_ ]denied|authentication/i.test(raw)
}

type KeyCall = (req: LlmJsonRequest) => Promise<LlmJsonResponse>

export async function checkAiKey(rawKey: string, call: KeyCall = generateStructuredJson): Promise<AiKeyCheck> {
  const key = rawKey.trim()
  if (!looksLikeKey(key)) return { message: NOT_A_KEY, accepted: false, works: false }
  try {
    await call({
      apiKey: key,
      tier: 'turbo',
      // No taskRole: 'scan' replies are cached by prompt, not by key, so a second key would be
      // "tested" against the first key's cached answer
      systemInstruction: 'Reply with the single word ok.',
      promptText: 'Say ok.',
      maxOutputTokens: 16,
      signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS)
    })
    return { message: WORKS, accepted: true, works: true }
  } catch (err) {
    if (wasRefused(err)) return { message: REFUSED, accepted: false, works: false }
    const kind = classifyLlmError(err)
    if (kind === 'daily-cap') return { message: USED_UP, accepted: true, works: false }
    if (kind === 'rate-limit') return { message: SLOW_DOWN, accepted: true, works: false }
    if (kind === 'network') return { message: OFFLINE, accepted: false, works: false }
    return { message: OTHER, accepted: false, works: false }
  }
}
