/**
 * Save watch — the pure part (no Electron): catching, as it happens, a page that sends a typed
 * answer by itself (decisions.md 2026-12-12 "A page that sends an answer by itself").
 *
 * Evidence: a quiz page on a real course site saved each answer a moment after it changed (a
 * background POST carrying the answer, no Save click) and showed no sign of it before the first
 * save, so the static check (browser/autosave-guard.ts: autosave words in its scripts, "saved at"
 * text, autosave-named elements) let the app type there in Review First.
 *
 * The outcome decides, not words: while the app writes into a tab of its own browser, every request
 * that tab makes with a changing method (anything but GET / HEAD / OPTIONS) is looked at; one whose
 * body or address carries a value the app wrote is the page sending an answer nobody clicked to
 * send, and it is held back (browser/transport-owned.ts `startOwnedSaveWatch`). Other requests —
 * heartbeats, page-view pings — pass untouched. What the fill does then is
 * browser/typing-save-watch.ts.
 *
 * Tokens (what is looked for): for text, the first `SAVE_WATCH_TOKEN_CHARS` characters of what was
 * typed (spaces folded), so a page that sends the box's value while it is still being typed is
 * caught as soon as that much is in it; for a choice, the chosen option's own `value` attribute (what
 * a form sends for it). A token shorter than `SAVE_WATCH_MIN_TOKEN` characters is never used: it
 * would match too much (a "4", a "yes").
 *
 * Matching: the request's address (query) and body are read as written, URL-decoded (`%20` and `+`),
 * JSON-unescaped and HTML-unescaped (and the escapes inside a URL-encoded body), with spaces
 * folded, and a token is looked for in each reading.
 */
import type { ExecutionPolicy } from '../policy/execution-policy'

/** Characters of a typed text used as its token. */
export const SAVE_WATCH_TOKEN_CHARS = 12
/** Shorter tokens are never used (they match too much). */
export const SAVE_WATCH_MIN_TOKEN = 4
/**
 * How long the watch stays on after the app's last write before the fill is judged: a page that
 * sends an answer when it changes, or a moment after (a short timer after the last key), shows
 * within it. Pages that save on a long timer (tens of seconds) are left to the static check.
 */
export const SAVE_WATCH_SETTLE_MS = 3_000
/**
 * How long the watch stays on after the fields were put back: putting a field back fires the same
 * events typing does, and the page may answer them with a request still carrying the typed value
 * from its own memory; that one is held back too.
 */
export const SAVE_WATCH_GRACE_MS = 2_000

/** A request the watch held back (never its body). */
export interface HeldRequest {
  method: string
  /** Address without its query (redactUrlForTrace) */
  url: string
  at: number
}

/** Methods that only read: every other method changes something. */
export function isChangingMethod(method: string): boolean {
  const m = String(method || '').toUpperCase()
  return m !== '' && m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS'
}

function fold(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

/** The token of a typed text (its first characters, spaces folded), or null when too short. */
export function textToken(value: string): string | null {
  const v = fold(value)
  if (v.length < SAVE_WATCH_MIN_TOKEN) return null
  // whole characters, never half a surrogate pair
  const chars = Array.from(v).slice(0, SAVE_WATCH_TOKEN_CHARS).join('').trim()
  return chars.length >= SAVE_WATCH_MIN_TOKEN ? chars : null
}

/** The token of a chosen option's value attribute, or null when too short. */
export function choiceToken(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim()
  return v.length >= SAVE_WATCH_MIN_TOKEN ? v : null
}

/** Tokens for one write: the texts typed (the raw value and what a rich box shows) and the choice values. */
export function answerTokens(p: { texts?: Array<string | null | undefined>; choices?: Array<string | null | undefined> }): string[] {
  const out = new Set<string>()
  for (const t of p.texts || []) {
    const k = textToken(String(t ?? ''))
    if (k) out.add(k)
  }
  for (const c of p.choices || []) {
    const k = choiceToken(c)
    if (k) out.add(k)
  }
  return [...out]
}

function urlDecode(s: string): string {
  const plus = s.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(plus)
  } catch {
    // a body with a stray % : decode what can be decoded, sequence by sequence
    return plus.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq)
      } catch {
        return seq
      }
    })
  }
}

function jsonUnescape(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (_m, e: string) => {
    if (e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16))
    return e === 'n' || e === 'r' || e === 't' || e === 'b' || e === 'f' ? ' ' : e
  })
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }
function htmlUnescape(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+|#39);/g, (m, e: string) => {
    if (e[0] === '#' && e[1]?.toLowerCase() === 'x') return String.fromCodePoint(parseInt(e.slice(2), 16))
    if (e[0] === '#' && e !== '#39') return String.fromCodePoint(parseInt(e.slice(1), 10))
    return NAMED[e] ?? m
  })
}

/** Every reading of a request text a token is looked for in (spaces folded). */
export function requestReadings(text: string): string[] {
  const raw = String(text || '')
  if (!raw) return []
  const url = urlDecode(raw)
  const views = [raw, url, jsonUnescape(raw), htmlUnescape(raw), jsonUnescape(url), htmlUnescape(url), htmlUnescape(jsonUnescape(raw))]
  return [...new Set(views.map(fold))]
}

/** The token a request carries (in its address or body), or null. */
export function requestCarriesAnswer(req: { url: string; body: string }, tokens: readonly string[]): string | null {
  const live = tokens.filter((t) => fold(t).length >= SAVE_WATCH_MIN_TOKEN)
  if (live.length === 0) return null
  let query = ''
  try {
    const u = new URL(req.url)
    query = u.search + u.hash
  } catch {
    query = String(req.url || '')
  }
  const readings = [...requestReadings(query), ...requestReadings(req.body)]
  for (const t of live) {
    const ft = fold(t)
    if (readings.some((r) => r.includes(ft))) return t
  }
  return null
}

/** The decision for one request of a watched tab: hold it back, or let it go. Pure. */
export function decideWatchedRequest(req: { method: string; url: string; body: string }, tokens: readonly string[]): 'cancel' | 'pass' {
  if (!isChangingMethod(req.method)) return 'pass'
  return requestCarriesAnswer(req, tokens) ? 'cancel' : 'pass'
}

/**
 * Whether a fill uses the save watch: a tab of the app's own browser (the student's browser cannot
 * see requests), a mode that types answers, may not type into a page that saves as you type, and
 * never clicks a persisting control (so nothing the app itself sends is ever held back — the watch
 * is never used where the app's own click could send the answers). Never in an offline eval run.
 * Today: Review First only.
 */
export function saveWatchApplies(policy: Pick<ExecutionPolicy, 'typeAnswers' | 'typeIntoAutosavingPage' | 'clickPersist'>, tab: { engine?: string } | null | undefined, evalMode: boolean): boolean {
  return Boolean(!evalMode && tab && tab.engine === 'app' && policy.typeAnswers && !policy.typeIntoAutosavingPage && !policy.clickPersist)
}

/** The plain signal for the log, the flight recorder and the note. */
export function runtimeSaveSignal(held: readonly HeldRequest[]): string {
  const n = held.length
  return `the page sent an answer by itself while it was being typed; the request was held back${n > 1 ? ` (${n} requests)` : ''}`
}
