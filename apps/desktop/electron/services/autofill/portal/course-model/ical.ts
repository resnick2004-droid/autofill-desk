/**
 * An iCalendar feed (RFC 5545) as dated items: the LMS calendar every student can copy from Canvas, D2L
 * and Moodle without any access of the app's own. Reads text the student gave (a saved feed file or the
 * feed's text); it never fetches an address, so a later change of stance on automated access needs no
 * rebuild here. A feed that is not a calendar is rejected whole.
 */
import { createHash } from 'crypto'
import type { CourseEvent } from './concept-types'

export interface ParsedCalendar {
  events: CourseEvent[]
  /** VEVENT blocks that had no title or no start and were left out. */
  skipped: number
}

function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}

function unescapeText(s: string): string {
  return s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim()
}

/** `20261203T235900Z`, `20261203T2359`, `20261203` → ISO 8601 (date only stays a date). */
export function isoOfIcalDate(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, se, z] = m
  if (h === undefined) return `${y}-${mo}-${d}`
  return `${y}-${mo}-${d}T${h}:${mi}:${se ?? '00'}${z ? 'Z' : ''}`
}

/** Null when the text is not an iCalendar document. */
export function parseIcal(text: string, feedId: string): ParsedCalendar | null {
  const lines = unfold(text || '')
  if (!lines.some((l) => /^BEGIN:VCALENDAR\s*$/i.test(l))) return null
  const events: CourseEvent[] = []
  let skipped = 0
  let cur: Record<string, string> | null = null
  for (const line of lines) {
    if (/^BEGIN:VEVENT\s*$/i.test(line)) {
      cur = {}
      continue
    }
    if (/^END:VEVENT\s*$/i.test(line)) {
      if (cur) {
        const startsAt = cur.DTSTART ? isoOfIcalDate(cur.DTSTART) : null
        const title = cur.SUMMARY ? unescapeText(cur.SUMMARY) : ''
        if (!startsAt || !title) skipped++
        else {
          const uid = cur.UID || `${title}|${startsAt}`
          events.push({
            id: `ev:${createHash('sha1').update(`${feedId}|${uid}`, 'utf8').digest('hex').slice(0, 12)}`,
            title,
            startsAt,
            description: cur.DESCRIPTION ? unescapeText(cur.DESCRIPTION).slice(0, 600) : undefined,
            feedId
          })
        }
      }
      cur = null
      continue
    }
    if (!cur) continue
    const colon = line.indexOf(':')
    if (colon < 1) continue
    // Property parameters (`DTSTART;TZID=...:`) are not needed: the value is what is dated
    const name = line.slice(0, colon).split(';')[0].toUpperCase()
    if (name in { UID: 1, SUMMARY: 1, DTSTART: 1, DESCRIPTION: 1 }) cur[name] = line.slice(colon + 1)
  }
  return { events, skipped }
}
