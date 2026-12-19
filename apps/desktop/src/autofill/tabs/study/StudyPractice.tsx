/**
 * Practice on screen (Duolingo's order): a progress bar, one question in the test's format, Check that
 * stays off until the student answers, then a coloured bar saying right or not with the explanation and
 * where it comes from, one more question on the same idea after a miss, and Continue. After the last
 * question, the results, the day's goal and streak, and the next review.
 */
import { useEffect, useRef, useState } from 'react'
import type { StudyAnswerResult, StudyBridgeApi, StudyHabitView, StudyPracticeQuizView, StudyQuestionView, StudyRecall } from '@copilot/shared'
import { FORMAT_LABEL, isWritten, minutesOfAnswers, nextReviewWords, streakWords, withFollowUp } from './practice-model'

export interface PracticeSitting {
  quiz: StudyPracticeQuizView
  course: string
}

export function StudyPractice({ api, sitting, onExit }: { api: StudyBridgeApi; sitting: PracticeSitting; onExit: () => void }): React.JSX.Element {
  const [queue, setQueue] = useState<StudyQuestionView[]>(sitting.quiz.questions)
  const [at, setAt] = useState(0)
  const [response, setResponse] = useState('')
  const [result, setResult] = useState<StudyAnswerResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [right, setRight] = useState(0)
  const [answered, setAnswered] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const question = queue[at]
  const finished = at >= queue.length

  useEffect(() => heading.current?.focus(), [at])

  const settle = (r: StudyAnswerResult): void => {
    setResult(r)
    if (r.correct !== null) {
      setAnswered((n) => n + 1)
      if (r.correct) setRight((n) => n + 1)
      setQueue((q) => withFollowUp(q, at, r.followUp))
    }
  }

  const check = async (selfRating?: StudyRecall): Promise<void> => {
    if (!question) return
    setBusy(true)
    setFailed(false)
    try {
      settle(await api.practiceAnswer({ course: sitting.course, itemId: question.id, response, ...(selfRating ? { selfRating } : {}) }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const next = (): void => {
    setResult(null)
    setResponse('')
    setAt((n) => n + 1)
  }

  if (queue.length === 0) {
    return (
      <div className="study-practice">
        <div className="empty-state">
          <strong>No questions to practise yet</strong>
          <p>{sitting.quiz.notes[0] ?? 'Questions appear once the app has read this course’s material.'}</p>
          <button type="button" className="af-btn" onClick={onExit}>
            Back to Study
          </button>
        </div>
      </div>
    )
  }

  if (finished) return <PracticeEnd api={api} sitting={sitting} right={right} answered={answered} onDone={onExit} />

  const share = (at + (result && result.correct !== null ? 1 : 0)) / queue.length
  return (
    <div className="study-practice">
      <div className="practice-top">
        <button type="button" className="af-link-btn" onClick={onExit}>
          Leave practice
        </button>
        <div className="practice-bar" role="progressbar" aria-label="Practice progress" aria-valuemin={0} aria-valuemax={queue.length} aria-valuenow={at}>
          <span style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <span className="practice-count">
          {at + 1} of {queue.length}
        </span>
      </div>

      <section className="practice-card" aria-label="Question">
        <p className="practice-kind">
          {question.conceptTitle || question.unitTitle} · {FORMAT_LABEL[question.format]}
          {question.why === 'forgotten' && at > 0 ? ' · Another try' : ''}
        </p>
        <h2 className="practice-stem" ref={heading} tabIndex={-1}>
          {question.stem}
        </h2>
        <Answer question={question} value={response} onChange={setResponse} locked={Boolean(result)} />
        {failed && (
          <p className="af-error" role="alert">
            That answer could not be checked. Try again.
          </p>
        )}
      </section>

      {result ? (
        <Verdict result={result} question={question} busy={busy} onRate={(r) => void check(r)} onContinue={next} last={at + 1 >= queue.length} />
      ) : (
        <div className="practice-foot">
          <button type="button" className="af-btn af-btn--primary" disabled={response.trim() === '' || busy} onClick={() => void check()}>
            {busy ? 'Checking…' : 'Check'}
          </button>
        </div>
      )}
    </div>
  )
}

function Answer({ question, value, onChange, locked }: { question: StudyQuestionView; value: string; onChange: (v: string) => void; locked: boolean }): React.JSX.Element {
  const choices = question.format === 'true-false' ? ['True', 'False'] : (question.choices ?? [])
  if (question.format === 'multiple-choice' || question.format === 'true-false') {
    return (
      <div className="practice-choices" role="radiogroup" aria-label="Choices">
        {choices.map((c) => {
          // The service reads "true" and "false" in lower case
          const sent = question.format === 'true-false' ? c.toLowerCase() : c
          return (
            <button key={c} type="button" role="radio" aria-checked={value === sent} className={`practice-choice ${value === sent ? 'is-picked' : ''}`} disabled={locked} onClick={() => onChange(sent)}>
              {c}
            </button>
          )
        })}
      </div>
    )
  }
  if (question.format === 'numeric') {
    return <input className="af-input practice-number" inputMode="decimal" aria-label="Your answer" placeholder="Type a number" value={value} disabled={locked} onChange={(e) => onChange(e.target.value)} />
  }
  return <textarea className="af-input practice-written" rows={4} aria-label="Your answer" placeholder="Write your answer in your own words" value={value} disabled={locked} onChange={(e) => onChange(e.target.value)} />
}

function Verdict({ result, question, busy, onRate, onContinue, last }: { result: StudyAnswerResult; question: StudyQuestionView; busy: boolean; onRate: (r: StudyRecall) => void; onContinue: () => void; last: boolean }): React.JSX.Element {
  const source = result.cite.sourceTitle ? `${result.cite.sourceTitle}${result.cite.page ? `, p. ${result.cite.page}` : ''}` : ''
  if (result.correct === null) {
    return (
      <div className="practice-verdict practice-verdict--ask" role="status">
        <div className="practice-verdict-text">
          <strong>Compare with the course</strong>
          <p>
            {result.answer} {result.explanation}
          </p>
          {source && <p className="practice-source">From {source}</p>}
          <p>How did your answer go?</p>
        </div>
        <div className="practice-verdict-actions">
          <button type="button" className="af-btn" disabled={busy} onClick={() => onRate('again')}>
            I missed it
          </button>
          <button type="button" className="af-btn" disabled={busy} onClick={() => onRate('good')}>
            I had it
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className={`practice-verdict ${result.correct ? 'practice-verdict--right' : 'practice-verdict--wrong'}`} role="status">
      <div className="practice-verdict-text">
        <strong>{result.correct ? 'Right' : 'Not quite'}</strong>
        {!result.correct && <p>The answer: {result.answer}</p>}
        <p>{result.explanation}</p>
        {result.feedback && <p>{result.feedback}</p>}
        {source && (
          <p className="practice-source">
            From {source}
            {result.cite.quote ? `: “${result.cite.quote.slice(0, 160)}”` : ''}
          </p>
        )}
        {isWritten(question.format) && <p className="practice-source">Checked against the course’s own words.</p>}
        {!result.correct && result.followUp && <p className="practice-source">One more question on this idea is next.</p>}
      </div>
      <div className="practice-verdict-actions">
        <button type="button" className="af-btn af-btn--primary" onClick={onContinue}>
          {last ? 'See results' : 'Continue'}
        </button>
      </div>
    </div>
  )
}

function PracticeEnd({ api, sitting, right, answered, onDone }: { api: StudyBridgeApi; sitting: PracticeSitting; right: number; answered: number; onDone: () => void }): React.JSX.Element {
  const [habit, setHabit] = useState<StudyHabitView | null>(null)
  const [review, setReview] = useState('')
  useEffect(() => {
    let live = true
    void api.overview().then((o) => live && setHabit(o.habit ?? null), () => undefined)
    void api.practice({ course: sitting.course }).then((p) => live && setReview(nextReviewWords(p, new Date())), () => undefined)
    return () => {
      live = false
    }
  }, [api, sitting.course])
  const minutes = minutesOfAnswers(answered)
  const goalShare = habit && habit.goalMinutes > 0 ? Math.min(1, habit.minutesToday / habit.goalMinutes) : 0
  const share = answered > 0 ? Math.round((right / answered) * 100) : 0
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  return (
    <div className="study-practice">
      <section className="practice-end" aria-label="Results">
        <h2 ref={heading} tabIndex={-1}>
          {share >= 80 ? 'Strong work' : share >= 50 ? 'Good practice' : 'Practice done'}
        </h2>
        <p className="practice-end-score">
          <strong>{right}</strong> of {answered} right <span>({share}%)</span>
        </p>
        <div className="practice-end-grid">
          <div className="practice-stat">
            <h3>Today’s goal</h3>
            <div className="practice-bar" role="progressbar" aria-label="Minutes toward today’s goal" aria-valuemin={0} aria-valuemax={habit?.goalMinutes ?? 0} aria-valuenow={habit?.minutesToday ?? 0}>
              <span style={{ width: `${Math.round(goalShare * 100)}%` }} />
            </div>
            <p>{habit ? `${habit.minutesToday} of ${habit.goalMinutes} minutes (${minutes} from this practice)` : `${minutes} minutes from this practice`}</p>
          </div>
          <div className="practice-stat">
            <h3>Streak</h3>
            <p className="practice-big">{habit ? streakWords(habit.streakDays) : '…'}</p>
            <p>{habit?.paused ? 'Nothing is due today, so the streak is paused, not lost.' : 'Any practice keeps it going.'}</p>
          </div>
          <div className="practice-stat">
            <h3>Next review</h3>
            <p className="practice-big">{review || '…'}</p>
            <p>Missed ideas come back sooner.</p>
          </div>
        </div>
        <div className="practice-foot">
          <button type="button" className="af-btn af-btn--primary" onClick={onDone}>
            Done
          </button>
        </div>
      </section>
    </div>
  )
}
