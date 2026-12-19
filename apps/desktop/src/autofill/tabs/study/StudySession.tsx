/**
 * A study session on screen (PLAN.md S5): one card at a time from the course's own material, each
 * with where it comes from. The student says how it went; a topic's cards count as one answer
 * when its last card is done. Simpler / More examples / Quiz me more change the next session in
 * one click.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudyAdaptation, StudyBridgeApi, StudyCardView, StudyCourseView, StudyExamView, StudyRecall, StudySessionView } from '@copilot/shared'
import { ASKED_ANSWERS, FORMAT_ASK, FORMAT_WORDS, READ_ANSWERS, minutesWords } from '../../study-words'
import { PendingAnswers } from './pending-answers'

export interface StudySessionProps {
  api: StudyBridgeApi
  course: string
  exam: StudyExamView | undefined
  info: StudyCourseView
  onCourse: (info: StudyCourseView) => void
  onShowGuide: () => void
  /** The course's topics, shown under the start and the end of a session (a card has the page to itself) */
  topics?: React.ReactNode
}

const ADAPT_WORDS: Array<{ adaptation: StudyAdaptation; label: string; said: string }> = [
  { adaptation: 'simpler', label: 'Simpler', said: 'Shorter, plainer cards from here on.' },
  { adaptation: 'example', label: 'More examples', said: 'More worked examples from here on.' },
  { adaptation: 'quiz-me', label: 'Quiz me more', said: 'More questions from here on.' }
]

/** A card asks something when it holds back an answer. */
const asks = (card: StudyCardView): boolean => Boolean(card.back)

export function StudySession({ api, course, exam, info, onCourse, onShowGuide, topics }: StudySessionProps): React.JSX.Element {
  const [session, setSession] = useState<StudySessionView | null>(null)
  const [at, setAt] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [answers, setAnswers] = useState<Array<{ topicId: string; entryId: string; recall: StudyRecall }>>([])
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [failed, setFailed] = useState(false)
  /** Answers of topics whose last card is still ahead: sent when the topic ends, the session changes, or the page is left */
  const pending = useRef(new PendingAnswers())

  /** A topic's cards count as one answer (the service takes the weakest of them). */
  const record = useCallback(
    async (topicId: string): Promise<void> => {
      // One that fails is kept, and sent again with the next thing that is sent (or when the page is left)
      const sent = await pending.current.send(topicId, async (recalls) => onCourse(await api.answer({ course, topicId, recalls })))
      if (!sent) setFailed(true)
    },
    [api, course, onCourse]
  )

  /** Everything answered and not yet sent: topics that ended, and ones whose sending failed. */
  const recordAll = useCallback(async (): Promise<void> => {
    for (const topicId of pending.current.topics()) await record(topicId)
  }, [record])

  // Leaving in the middle of a topic keeps what was answered
  useEffect(() => {
    const left = pending.current
    return () => {
      for (const { topicId, recalls } of left.takeAll()) void api.answer({ course, topicId, recalls }).catch(() => undefined)
    }
  }, [api, course])

  /** A new session; `keep` goes on with the sitting under way, leaving out what was already answered. */
  const start = async (keep = false): Promise<void> => {
    setBusy(true)
    try {
      setFailed(false)
      // A new sitting starts from what the last one found
      if (!keep) await recordAll()
      const next = await api.session({ course, ...(exam ? { examId: exam.id } : {}) })
      const answered = new Set(keep ? answers.map((a) => a.entryId) : [])
      const cards = next.cards.filter((c) => !answered.has(c.entryId))
      // A topic with no card left in the changed session is finished
      if (keep) for (const topicId of pending.current.topics()) if (!cards.some((c) => c.topicId === topicId)) await record(topicId)
      setSession({ ...next, cards })
      setAt(0)
      setRevealed(false)
      if (!keep) setAnswers([])
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const adapt = async (adaptation: StudyAdaptation, words: string): Promise<void> => {
    setBusy(true)
    try {
      onCourse(await api.adapt({ course, adaptation }))
      setSaid(words)
      // The cards still ahead are made again the new way; what was answered is not asked again
      if (session) await start(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const answer = async (card: StudyCardView, recall: StudyRecall): Promise<void> => {
    if (!session || busy) return
    setAnswers((all) => [...all, { topicId: card.topicId, entryId: card.entryId, recall }])
    pending.current.add(card.topicId, recall)
    setSaid('')
    // The topic's last card: its cards count as one answer. The session's last card sends all that is left
    const last = at + 1 >= session.cards.length
    if (last || !session.cards.slice(at + 1).some((c) => c.topicId === card.topicId)) {
      setBusy(true)
      setFailed(false)
      if (last) await recordAll()
      else await record(card.topicId)
      setBusy(false)
    }
    setAt(at + 1)
    setRevealed(false)
  }

  const star = async (card: StudyCardView): Promise<void> => {
    if (!session || !card.entryId) return
    try {
      const { starred } = await api.star({ course, entryId: card.entryId, starred: !card.starred })
      setSession({ ...session, cards: session.cards.map((c) => (c.entryId === card.entryId ? { ...c, starred } : c)) })
    } catch {
      setFailed(true)
    }
  }

  const problem = failed && (
    <div className="notice notice--warn" role="alert">
      <span>That did not go through. Your answers are kept and are sent again as you go on.</span>
    </div>
  )

  if (!session) {
    return (
      <>
        <section className="section" aria-label="Session">
        {problem}
        <div className="af-card study-start">
          <div>
            <h2 className="study-start-title">A {minutesWords(info.sessionMinutes)} session</h2>
            <p className="af-muted">Weakest topics first, each card from your course's own material.{info.simpler ? ' Set to simpler cards.' : ''}</p>
          </div>
          <div className="page-actions">
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={busy} onClick={() => void adapt('shorter', '')}>
              Shorter
            </button>
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={busy} onClick={() => void adapt('longer', '')}>
              Longer
            </button>
            <button type="button" className="af-btn af-btn--primary" disabled={busy} onClick={() => void start()}>
              {busy ? 'Getting it ready…' : 'Start session'}
            </button>
          </div>
        </div>
      </section>
        {topics}
      </>
    )
  }

  const total = session.cards.length
  if (at >= total && answers.length > 0) {
    const known = answers.filter((a) => a.recall === 'good' || a.recall === 'easy').length
    const studied = new Set(answers.map((a) => a.topicId)).size
    return (
      <>
        <section className="section" aria-label="Session">
        {problem}
        <div className="af-card study-start">
          <div>
            <h2 className="study-start-title">Session done</h2>
            <p className="af-muted">
              {answers.length} card{answers.length === 1 ? '' : 's'} on {studied} topic{studied === 1 ? '' : 's'} · {known} went well. What needs another look comes back first next time.
            </p>
          </div>
          <div className="page-actions">
            <button type="button" className="af-btn" onClick={onShowGuide}>
              Guide & cheat sheet
            </button>
            <button type="button" className="af-btn af-btn--primary" disabled={busy} onClick={() => void start()}>
              Another session
            </button>
          </div>
        </div>
      </section>
        {topics}
      </>
    )
  }

  if (total === 0) {
    return (
      <section className="section" aria-label="Session">
        <div className="empty-state">
          <strong>Nothing to study in these topics yet</strong>
          <p>The app found no terms, ideas or examples in what it read for them.</p>
          <button type="button" className="af-btn" onClick={() => setSession(null)}>
            Back
          </button>
        </div>
      </section>
    )
  }

  const card = session.cards[at]
  const waiting = asks(card) && !revealed
  const choices = asks(card) ? ASKED_ANSWERS : READ_ANSWERS
  return (
    <section className="section" aria-label="Session">
      {problem}
      <div className="study-progress">
        <div className="progress-track" role="progressbar" aria-label="Session progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={at}>
          <div className="progress-fill" style={{ width: `${Math.round((at / total) * 100)}%` }} />
        </div>
        <span className="af-muted">
          Card {at + 1} of {total}
        </span>
      </div>

      <article className="af-card study-card">
        <div className="study-card-top">
          <span className="chip chip--accent">{FORMAT_WORDS[card.format]}</span>
          <span className="af-muted study-card-topic">{card.topicTitle}</span>
          {card.entryId && (
            <button type="button" className={`af-link-btn study-link study-star ${card.starred ? 'is-on' : ''}`} aria-pressed={card.starred} onClick={() => void star(card)} title="Starred things go with this course's assignments in Automate">
              {card.starred ? '★ Kept for assignments' : '☆ Keep for assignments'}
            </button>
          )}
        </div>
        {FORMAT_ASK[card.format] && <p className="af-muted study-card-ask">{FORMAT_ASK[card.format]}</p>}
        <p className="study-card-front">{card.front}</p>
        {card.body && <p className="study-card-body">{card.body}</p>}
        {card.sides && (
          <div className="study-sides">
            {card.sides.map((side) => (
              <div className="study-side" key={side.title}>
                <strong>{side.title}</strong>
                <p>{side.text}</p>
              </div>
            ))}
          </div>
        )}
        {asks(card) && revealed && (
          <div className="study-card-back" aria-live="polite">
            <small className="af-muted">Answer</small>
            <p>{card.back}</p>
          </div>
        )}
        <small className="af-muted study-card-source">From: {card.sources.join(' · ')}</small>
      </article>

      <div className="study-answer-row">
        {waiting ? (
          <button type="button" className="af-btn af-btn--primary" onClick={() => setRevealed(true)}>
            Show answer
          </button>
        ) : (
          <div className="page-actions" role="group" aria-label="How did it go?">
            {choices.map((c) => (
              <button key={c.label} type="button" className={`af-btn ${c.recall === 'good' ? 'af-btn--primary' : ''}`} disabled={busy} onClick={() => void answer(card, c.recall)}>
                {c.label}
              </button>
            ))}
          </div>
        )}
        <div className="page-actions" role="group" aria-label="Change the session">
          {ADAPT_WORDS.map((a) => (
            <button key={a.adaptation} type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={busy} onClick={() => void adapt(a.adaptation, a.said)}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
      {said && (
        <p className="af-muted" role="status">
          {said}
        </p>
      )}
    </section>
  )
}
