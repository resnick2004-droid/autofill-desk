/**
 * Which already-open tab matches a class's external destination (`findMatchingOpenBrowserTab`).
 * Pure: shared by both transports (browser/transport-applescript.ts, browser/transport-owned.ts),
 * moved here unchanged from the AppleScript transport so both pick the same tab from the same list.
 */
import type { BrowserTabTarget } from './types'

const STOP_MATCH_WORDS = new Set([
  'external',
  'platform',
  'site',
  'course',
  'page',
  'portal',
  'home',
  'tab',
  'homework',
  'assignments',
  'assignment',
  'quizzes',
  'content',
  'module',
  'modules',
  'online',
  'school',
  'class',
  'link',
  'open',
  'tool',
  'login',
  'email',
  'inbox'
])

export interface OpenTabMatchHints {
  workUrl?: string
  workLabel?: string
  excludePortalDomain?: string
}

/**
 * True when a tab sits on a stale sign-out, login, error, or one-time OAuth/SSO callback URL
 * (such as `/oauth2/callback?code=...&state=...` after a transient network blip). Such tabs must
 * never hijack a fresh external platform launch.
 */
export function isStaleAuthCallbackUrl(rawUrl: string, title = ''): boolean {
  const url = String(rawUrl || '').trim()
  if (!url) return true
  if (/^(chrome-error|about|data|javascript):/i.test(url)) return true
  if (
    /\/(logout|logged[-_]?out|signout|sign[-_]?out|login|signin|sign[-_]?in|session[-_]?expired)\b/i.test(url) ||
    /\/(oauth2?|auth|sso|oidc|saml)\/(callback|authorize|redirect|acs|error)\b/i.test(url) ||
    /[?&]code=[^&]+&state=[^&]+/i.test(url) ||
    /[?&]state=[^&]+&code=[^&]+/i.test(url)
  ) {
    return true
  }
  if (/\b(logout|logged out|signed out|sign in|log in|session expired)\b/i.test(title)) {
    return true
  }
  return false
}

export function matchOpenTab(tabs: BrowserTabTarget[], hints: OpenTabMatchHints): BrowserTabTarget | null {
  if (tabs.length === 0) return null

  const getHost = (u: string): string => {
    try {
      return new URL(u).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      return ''
    }
  }

  const excluded = (hints.excludePortalDomain || '').toLowerCase()
  const targetHost = hints.workUrl ? getHost(hints.workUrl) : ''
  const keywords = (hints.workLabel || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP_MATCH_WORDS.has(w))

  // Never hijack an external platform launch with a stale logged-out, sign-in, OAuth callback, or error tab
  const usableTabs = tabs.filter((t) => !isStaleAuthCallbackUrl(t.url, t.title || ''))
  if (usableTabs.length === 0) return null

  // Prefer exact non-portal hostname match first
  if (targetHost && targetHost !== excluded) {
    const hostHit = usableTabs.find((t) => {
      const h = getHost(t.url)
      return h && (h === targetHost || h.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${h}`))
    })
    if (hostHit) return hostHit
  }

  // Otherwise match by distinctive platform keywords from workLabel (e.g. "webassign", "cengage", "gradescope")
  if (keywords.length > 0) {
    const kwHit = usableTabs.find((t) => {
      const h = getHost(t.url)
      if (!h || (excluded && (h === excluded || h.endsWith(`.${excluded}`)))) return false
      if (/^(chrome|about|edge|brave|arc):/i.test(t.url)) return false
      const hay = `${h} ${t.url} ${t.title}`.toLowerCase()
      return keywords.some((kw) => hay.includes(kw))
    })
    if (kwHit) return kwHit
  }

  return null
}
