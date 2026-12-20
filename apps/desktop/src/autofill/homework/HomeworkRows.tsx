import type React from 'react'
import type { PortalMissionItem } from '@copilot/shared'
import { Chip } from '../components/UiPrimitives'
import { homeworkRowOf, type HomeworkRow } from './homework-model'

/**
 * One row of homework: a type badge, the title, the course code and due time, one pill and one
 * button. Clicking the row opens its side panel; the button does the one thing the row's state
 * calls for (Start, Check or Practice) and is quiet, because the panel holds the page's main button.
 */
export function HomeworkRowView({
  row,
  selected,
  onOpen,
  onButton,
  buttonDisabled
}: {
  row: HomeworkRow
  selected: boolean
  onOpen: () => void
  onButton: () => void
  buttonDisabled: boolean
}): React.JSX.Element {
  return (
    <div className={`hw-row ${selected ? 'is-selected' : ''}`}>
      <button type="button" className="hw-row-main" aria-pressed={selected} aria-label={`Open details for ${row.title}`} onClick={onOpen}>
        <span className="hw-badge">{row.badge}</span>
        <span className="hw-title">{row.title}</span>
        <span className="hw-meta">
          <span className="hw-code">{row.code}</span>
          <span aria-hidden="true"> · </span>
          <span className={`hw-due ${row.dueTone ? `hw-due--${row.dueTone}` : ''}`}>{row.due}</span>
        </span>
      </button>
      <Chip tone={row.pill.tone}>{row.pill.label}</Chip>
      <button
        type="button"
        className="af-btn af-btn--quiet af-btn--sm hw-row-btn"
        disabled={row.button.disabled || (row.button.kind === 'start' && buttonDisabled)}
        aria-label={`${row.button.label}: ${row.title}`}
        onClick={onButton}
      >
        {row.button.label}
      </button>
    </div>
  )
}

/** A list of rows for the given tasks */
export function HomeworkRows({
  items,
  now,
  scheduleKinds,
  selectedId,
  onOpen,
  onButton,
  buttonDisabled
}: {
  items: readonly PortalMissionItem[]
  now: Date
  scheduleKinds?: ReadonlyMap<string, 'exam' | 'quiz'>
  selectedId: string | null
  onOpen: (item: PortalMissionItem) => void
  onButton: (item: PortalMissionItem, kind: HomeworkRow['button']['kind']) => void
  buttonDisabled: boolean
}): React.JSX.Element {
  return (
    <div className="hw-list">
      {items.map((item) => {
        const row = homeworkRowOf(item, now, scheduleKinds?.get(item.id))
        return <HomeworkRowView key={item.id} row={row} selected={selectedId === item.id} onOpen={() => onOpen(item)} onButton={() => onButton(item, row.button.kind)} buttonDisabled={buttonDisabled} />
      })}
    </div>
  )
}
