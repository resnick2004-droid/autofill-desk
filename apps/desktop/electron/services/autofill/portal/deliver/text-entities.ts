const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' }

/**
 * Turns HTML entities a model wrote as text (`&apos;`, `&#39;`, `&amp;`) into the characters they
 * stand for. The file builders escape `&` themselves, so an entity left in the text reaches the
 * reader as the literal `&amp;apos;`. Runs twice for a model that escaped an already-escaped `&amp;apos;`.
 */
export function decodeHtmlEntities(text: string): string {
  const once = (s: string): string =>
    s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex?: string, dec?: string, name?: string) => {
      const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : NaN
      if (!Number.isNaN(code)) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
      return NAMED[(name || '').toLowerCase()] ?? whole
    })
  const first = once(text)
  return first === text ? text : once(first)
}

/** The same for every string inside a model's JSON answer. */
export function decodeEntitiesDeep<T>(value: T): T {
  if (typeof value === 'string') return decodeHtmlEntities(value) as T
  if (Array.isArray(value)) return value.map((v) => decodeEntitiesDeep(v)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeEntitiesDeep(v)])) as T
  return value
}
