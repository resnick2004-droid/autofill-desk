/**
 * Decides whether an already-open browser tab is THIS assignment, so a run can reuse it instead of
 * opening a duplicate. Universal rule (no per-site knowledge):
 *
 *  1. Same address (scheme/host/path/query, ignoring #fragment and query order) → it's this one.
 *  2. Otherwise a title match is trusted ONLY when no other checklist item has the same title.
 *     Two courses can both have a "Final Project" or "Quiz 1" on the same LMS — matching those by
 *     title alone handed one course's page to another course's task (live loop, ECON 320 / 361).
 *     External tools (publisher homework) still match by unique title, since their URLs change
 *     through sign-in redirects.
 */

export interface OpenTabLike {
  url: string
  title: string
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Address identity: host + path + sorted query, no fragment. */
export function normalizeAssignmentAddress(url: string): string {
  try {
    const u = new URL(url)
    const params = [...u.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)))
    const query = params.map(([k, v]) => `${k}=${v}`).join('&')
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`
  } catch {
    return ''
  }
}

function normTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function findReusableAssignmentTab<T extends OpenTabLike>(
  openTabs: T[],
  item: { title: string; url?: string },
  effectiveUrl: string,
  allItemTitles: string[]
): T | null {
  const host = hostOf(effectiveUrl)
  if (!host) return null
  const sameHost = [...openTabs].reverse().filter((t) => hostOf(t.url) === host)

  const wanted = new Set([normalizeAssignmentAddress(effectiveUrl), normalizeAssignmentAddress(item.url || '')].filter(Boolean))
  const byAddress = sameHost.find((t) => wanted.has(normalizeAssignmentAddress(t.url)))
  if (byAddress) return byAddress

  const itemTitle = normTitle(item.title)
  if (itemTitle.length < 4) return null
  const sharedTitle = allItemTitles.filter((t) => normTitle(t) === itemTitle).length > 1
  if (sharedTitle) return null
  return (
    sameHost.find((t) => normTitle(t.title).includes(itemTitle) && !/\bhome\b/i.test(t.title)) ?? null
  )
}
