/**
 * The Study page's lists: units with a mastery ring that open to their ideas (Strong, Shaky or New),
 * today's plan, and the two source cards (From your grades, Outside sources).
 */
import { useState } from 'react'
import type { StudyBlockView, StudyExamView, StudyGradeView, StudyOutsideSource } from '@copilot/shared'
import { BentoCard, Pill, ProgressRing } from '../../components/UiPrimitives'
import { BLOCK_WORDS, dayWords, minutesWords } from '../../study-words'
import { IDEA_CHIP, IDEA_WORDS, type UnitRow } from './practice-model'

export function UnitList({ rows, busy, onPractise }: { rows: readonly UnitRow[]; busy: boolean; onPractise: (unitId: string) => void }): React.JSX.Element {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <BentoCard title="Units" subtitle="Weakest ideas first inside each unit">
      <div className="study-units">
        {rows.map((u) => {
          const shown = open === u.unitId
          return (
            <div className={`study-unit ${shown ? 'is-open' : ''}`} key={u.unitId}>
              <button type="button" className="study-unit-head" aria-expanded={shown} onClick={() => setOpen(shown ? null : u.unitId)}>
                <ProgressRing value={u.mastery} size={54} label={`${u.title} mastery`} />
                <span className="study-unit-title">
                  <strong>{u.title}</strong>
                  <small>{u.ideas.length === 1 ? '1 idea' : `${u.ideas.length} ideas`}</small>
                </span>
                <span className="study-unit-caret" aria-hidden="true">
                  {shown ? '▴' : '▾'}
                </span>
              </button>
              {shown && (
                <div className="study-unit-body">
                  {u.ideas.length === 0 ? (
                    <p className="af-muted">No ideas picked out of this unit yet.</p>
                  ) : (
                    <ul className="study-ideas">
                      {u.ideas.map((c) => (
                        <li key={c.conceptId}>
                          <span>{c.title}</span>
                          <span className={IDEA_CHIP[c.level]}>{IDEA_WORDS[c.level]}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button type="button" className="af-btn af-btn--secondary" disabled={busy || u.questions === 0} onClick={() => onPractise(u.unitId)}>
                    Practise this unit
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </BentoCard>
  )
}

export function TodayPlan({ exam, today, onMark }: { exam: StudyExamView; today: string; onMark: (block: StudyBlockView, done: boolean) => void }): React.JSX.Element | null {
  const [all, setAll] = useState(false)
  const plan = exam.plan
  if (!plan) return null
  const shown = (all ? plan.blocks : plan.blocks.filter((b) => b.day === today)).slice().sort((a, b) => a.day.localeCompare(b.day))
  return (
    <BentoCard title="Today’s plan" subtitle={`${minutesWords(plan.doneMinutes)} of ${minutesWords(plan.totalMinutes)} planned for ${exam.title} done`}>
      {plan.short && <p className="notice notice--warn">There are not enough days left for everything; the rest goes into the final review.</p>}
      {shown.length === 0 && <p className="af-muted">Nothing planned for today.</p>}
      <div className="row-list">
        {shown.map((b) => (
          <label className="af-row study-block study-block-check" key={b.id}>
            <input type="checkbox" checked={b.done} onChange={(e) => onMark(b, e.target.checked)} />
            <span className="study-block-text">
              <span className={b.done ? 'study-done' : ''}>
                {all ? `${dayWords(b.day, today)} · ` : ''}
                {BLOCK_WORDS[b.kind]}
                {b.topics.length > 0 ? `: ${b.topics.join(', ')}` : ''}
              </span>
              <small>{minutesWords(b.minutes)}</small>
            </span>
          </label>
        ))}
      </div>
      <button type="button" className="af-link-btn study-link" onClick={() => setAll((v) => !v)}>
        {all ? 'Show only today' : 'Show the whole plan'}
      </button>
    </BentoCard>
  )
}

export function GradesCard({ grades }: { grades: readonly StudyGradeView[] }): React.JSX.Element {
  return (
    <BentoCard title="From your grades" subtitle="Your school’s grades change what the app thinks you know">
      {grades.length === 0 ? (
        <p className="bento-empty af-muted">No grades read for this course yet.</p>
      ) : (
        <ul className="study-ideas">
          {grades.slice(0, 5).map((g) => (
            <li key={`${g.title}|${g.gradedAt}`}>
              <span>{g.title}</span>
              <Pill tone={g.possible > 0 && g.earned / g.possible >= 0.7 ? 'done' : 'due'}>
                {g.earned} of {g.possible}
              </Pill>
            </li>
          ))}
        </ul>
      )}
    </BentoCard>
  )
}

/** Concepts shown open; the rest fold into one "more" control so a long course keeps a short card. */
export const OUTSIDE_CONCEPTS_SHOWN = 4

function OutsideGroup({ concept, sources }: { concept: string; sources: readonly StudyOutsideSource[] }): React.JSX.Element {
  return (
    <div className="study-outside-group">
      <p className="study-outside-concept">{concept}</p>
      <ul className="study-ideas">
        {sources.map((s) => (
          <li key={s.url}>
            <span>
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.title}
              </a>
              <small className="study-outside-about">
                {s.from}. {s.about}
              </small>
            </span>
            <Pill tone="neutral">Outside source</Pill>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function OutsideCard({ sources, looking = false }: { sources: readonly StudyOutsideSource[]; looking?: boolean }): React.JSX.Element {
  const groups = new Map<string, StudyOutsideSource[]>()
  for (const s of sources) groups.set(s.concept, [...(groups.get(s.concept) ?? []), s])
  const all = [...groups.entries()]
  const rest = all.slice(OUTSIDE_CONCEPTS_SHOWN)
  return (
    <BentoCard title="Outside sources" subtitle="Free resources that are not your course’s own material">
      {all.length === 0 ? (
        <p className="bento-empty af-muted">
          {looking ? 'Looking for free resources on the ideas your course covers only briefly…' : 'None yet. Free resources for ideas your course covers only briefly appear here, marked as outside.'}
        </p>
      ) : (
        <>
          {all.slice(0, OUTSIDE_CONCEPTS_SHOWN).map(([concept, list]) => (
            <OutsideGroup key={concept} concept={concept} sources={list} />
          ))}
          {rest.length > 0 && (
            <details className="study-outside-more">
              <summary>{rest.length === 1 ? '1 more idea' : `${rest.length} more ideas`}</summary>
              {rest.map(([concept, list]) => (
                <OutsideGroup key={concept} concept={concept} sources={list} />
              ))}
            </details>
          )}
        </>
      )}
    </BentoCard>
  )
}
