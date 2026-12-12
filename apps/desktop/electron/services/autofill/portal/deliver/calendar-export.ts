import { writeFileSync } from 'fs'
import { join } from 'path'
import { app, shell } from 'electron'
import type { PortalMissionItem } from '@copilot/shared'

function escapeIcsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

function formatIcsDateTime(dateStr?: string, timeStr?: string): { start: string; end: string } {
  const now = new Date()
  let year = now.getFullYear()
  let month = now.getMonth()
  let day = now.getDate() + 1

  const iso = dateStr?.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (iso) {
    year = Number(iso[1])
    month = Number(iso[2]) - 1
    day = Number(iso[3])
  }

  let hour = 14
  let minute = 0
  const tm = timeStr?.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  if (tm) {
    hour = Number(tm[1])
    minute = tm[2] ? Number(tm[2]) : 0
    const meridiem = tm[3]?.toLowerCase()
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  }

  const startDate = new Date(year, month, day, hour, minute, 0)
  const endDate = new Date(startDate.getTime() + 30 * 60 * 1000)

  const fmt = (d: Date): string =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`

  return { start: fmt(startDate), end: fmt(endDate) }
}

/** Generate a native .ics calendar invite file and open it in Apple Calendar / Outlook */
export async function exportIcsCalendarInvite(
  item: PortalMissionItem
): Promise<{ ok: boolean; error?: string }> {
  const sa = item.suggestedAction
  if (!sa) return { ok: false, error: 'No calendar event details found for this item.' }

  const title = sa.eventTitle || `${item.course}: ${item.title}`
  const { start, end } = formatIcsDateTime(sa.eventDate, sa.eventTime)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const description = [sa.eventNotes, item.summary, item.url ? `Portal: ${item.url}` : '']
    .filter(Boolean)
    .join('\n')

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AutoFill Studio//Portal Autopilot//EN',
    'BEGIN:VEVENT',
    `UID:${item.id}@autofill-studio.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${escapeIcsText(title)}`,
    sa.eventLocation ? `LOCATION:${escapeIcsText(sa.eventLocation)}` : '',
    description ? `DESCRIPTION:${escapeIcsText(description)}` : '',
    'END:VEVENT',
    'END:VCALENDAR'
  ]
    .filter(Boolean)
    .join('\r\n')

  const safeSlug = title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'meeting'
  const filePath = join(app.getPath('temp'), `autofill_${safeSlug}_${Date.now()}.ics`)
  writeFileSync(filePath, ics, 'utf8')
  const openErr = await shell.openPath(filePath)
  if (openErr) return { ok: false, error: openErr }
  return { ok: true }
}


