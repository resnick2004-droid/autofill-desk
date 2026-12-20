import { useState } from 'react'
import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { importanceChipOf, plainDue } from '../today-model'
import { BentoCard, Chip } from '../components/UiPrimitives'
import type { MissionActions } from './use-mission-actions'

const GROUPS: Array<{ bucket: PortalMissionItem['bucket']; label: string }> = [
  { bucket: 'action_needed', label: 'Needs you' },
  { bucket: 'upcoming', label: 'Coming up' },
  { bucket: 'note', label: 'Announcements and notes' }
]

/**
 * Today's announcements: messages from instructors, meeting requests, room changes and other
 * notes that are not homework. A row keeps three controls (handled, open on the portal, remove);
 * a drafted email or a calendar entry for it opens under "Drafted for you".
 */
export function Announcements({ items, actions, now }: { items: readonly PortalMissionItem[]; actions: MissionActions; now: Date }): React.JSX.Element {
  const api = window.autofillApi!
  const [copied, setCopied] = useState<string | null>(null)
  const [calendar, setCalendar] = useState<Record<string, string>>({})
  const copyDraft = (item: PortalMissionItem): void => {
    const a = item.suggestedAction
    const text = [a?.subject ? `Subject: ${a.subject}` : '', a?.body || ''].filter(Boolean).join('\n\n')
    if (!text) return
    void navigator.clipboard.writeText(text)
    setCopied(item.id)
    setTimeout(() => setCopied((cur) => (cur === item.id ? null : cur)), 2000)
  }
  const exportCalendar = async (id: string): Promise<void> => {
    setCalendar((p) => ({ ...p, [id]: 'Opening…' }))
    try {
      const res = await api.exportCalendarInvite(id)
      setCalendar((p) => ({ ...p, [id]: res.ok ? 'Opened in Calendar' : res.error || 'Could not export' }))
    } catch {
      setCalendar((p) => ({ ...p, [id]: 'Could not export' }))
    }
  }
  return (
    <BentoCard title="Announcements" subtitle={items.length > 0 ? `${items.length} to read` : undefined}>
      {items.length === 0 ? (
        <p className="bento-empty af-muted">Messages from instructors, meeting requests and room changes appear here.</p>
      ) : (
        GROUPS.map((g) => {
          const rows = items.filter((i) => i.bucket === g.bucket)
          if (rows.length === 0) return null
          return (
            <div key={g.bucket} className="announce-group">
              <h3 className="announce-head">{g.label}</h3>
              {rows.map((item) => {
                const due = plainDue(item, now)
                const imp = importanceChipOf(item, null, due === 'No date' ? '' : due)
                const a = item.suggestedAction
                return (
                  <div key={item.id} className="alert-row">
                    <div className="alert-top">
                      <div className="task-main">
                        <div className="task-title-line">
                          <span className="task-title task-title--plain">{item.title}</span>
                          {imp && <Chip tone={imp.tone}>{imp.label}</Chip>}
                        </div>
                        <div className="task-meta">
                          <span className="task-course">{item.course || 'General'}</span>
                          {item.dueLabel && (
                            <>
                              <span className="sep">·</span>
                              <span>{due}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="task-actions">
                        <button type="button" className="icon-btn" title="Mark as handled" aria-label={`Mark ${item.title} as handled`} onClick={() => actions.patchItem(item.id, { status: 'completed' })}>
                          ✓
                        </button>
                        {item.url && (
                          <button type="button" className="icon-btn" title="Open on your portal" aria-label={`Open ${item.title} on your portal`} onClick={() => void api.openPortalUrl(item.url)}>
                            ↗
                          </button>
                        )}
                        <button type="button" className="icon-btn ap-icon-btn--danger" title="Remove" aria-label={`Remove ${item.title}`} onClick={() => void actions.removeItems([item.id], `Removed “${item.title}”`)}>
                          ×
                        </button>
                      </div>
                    </div>
                    {item.summary && <p className="alert-summary">{item.summary}</p>}
                    {a && (
                      <details className="more-ways">
                        <summary>Drafted for you</summary>
                        <div className="action-box more-ways-body">
                          {a.kind === 'email' && (
                            <>
                              <div className="draft-subject">
                                Email{a.recipient ? ` to ${a.recipient}` : ''}
                                {a.subject ? `: ${a.subject}` : ''}
                              </div>
                              {a.body && <p className="draft-body">{a.body}</p>}
                              <div className="af-inline-compact">
                                <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => copyDraft(item)}>
                                  {copied === item.id ? 'Copied' : 'Copy draft'}
                                </button>
                                <a className="af-btn af-btn--sm" href={`mailto:${encodeURIComponent(a.recipient || '')}?subject=${encodeURIComponent(a.subject || item.title)}&body=${encodeURIComponent(a.body || '')}`}>
                                  Open in mail
                                </a>
                              </div>
                            </>
                          )}
                          {a.kind === 'calendar' && (
                            <>
                              <div className="draft-subject">{a.eventTitle || item.title}</div>
                              <div className="af-muted">{[a.eventDate, a.eventTime, a.eventLocation].filter(Boolean).join(' · ')}</div>
                              <button type="button" className="af-btn af-btn--sm" onClick={() => void exportCalendar(item.id)}>
                                {calendar[item.id] || 'Add to calendar'}
                              </button>
                            </>
                          )}
                          {a.kind === 'manual' && <span>{a.label}</span>}
                        </div>
                      </details>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })
      )}
    </BentoCard>
  )
}
