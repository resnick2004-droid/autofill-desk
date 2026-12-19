/**
 * Overview of one course (Courses → Overview): its units by week with the files and work in each and a
 * progress bar from mastery, the next test with how ready the student is and Practise, and what the course
 * says about AI and where that was found. Read only: it shows what the Course Model holds.
 */
import type React from 'react'
import type { CoursePageUnit, CoursePageView } from '@copilot/shared'
import { BentoCard, Button, Pill, ShareBar } from '../../components/UiPrimitives'
import { WORK_KIND_WORDS, percentOf, readinessWords, scoreWords, shortDate, testWhen } from './course-words'

const OPEN_FIRST = 3

export interface CourseOverviewProps {
  page: CoursePageView
  /** False while the Add a test form is open: its button is then the page's one main button. */
  practiseIsMain: boolean
  /** Opens a practice session for the next test (or the whole course when there is none). */
  onPractise: (examId?: string) => void
  onGuide: (examId?: string) => void
  /** The tests list and the course's autopilot, under the cards. */
  more: React.ReactNode
}

export function CourseOverview({ page, practiseIsMain, onPractise, onGuide, more }: CourseOverviewProps): React.JSX.Element {
  const test = page.nextTest
  return (
    <div className="course-overview">
      <BentoCard title="Units by week" subtitle={page.units.length === 0 ? undefined : `${page.units.length} units · the bar shows how well you know each one`} className="course-area-units">
        {page.units.length === 0 ? (
          <p className="af-muted bento-empty">The app reads a course’s weeks the first time it works on one of its assignments. They show up here after that.</p>
        ) : (
          <div className="unit-list">
            {page.units.map((u, i) => (
              <UnitRow key={u.id} unit={u} open={i < OPEN_FIRST} />
            ))}
          </div>
        )}
      </BentoCard>

        <BentoCard title={test ? 'Next test' : 'No test found yet'} subtitle={test ? undefined : 'Add one under All tests and quizzes, or the app finds it in the syllabus.'} className="course-area-test next-test">
          {test && (
            <div className="next-test-body">
              <strong className="next-test-title">{test.title}</strong>
              <span className="af-muted">{testWhen(test)}</span>
              {test.units.length > 0 && <span className="af-muted next-test-units">Covers {test.units.join(', ')}</span>}
              <div className="ready">
                <span className="ready-head">
                  <span>Ready</span>
                  <strong>{test.readiness === null ? 'Not measured yet' : `${percentOf(test.readiness)}%`}</strong>
                </span>
                <ShareBar value={test.readiness ?? 0} label="Ready for this test" />
                <span className="af-muted">{readinessWords(test.readiness)}</span>
              </div>
            </div>
          )}
          <div className="next-test-actions">
            <Button variant={practiseIsMain ? 'main' : 'secondary'} onClick={() => onPractise(test?.examId)}>
              Practise
            </Button>
            <Button onClick={() => onGuide(test?.examId)}>Study guide</Button>
          </div>
        </BentoCard>

        <BentoCard title="What the course says about AI" subtitle="Quoted from the course, so you know what is allowed." className="course-area-rule">
          {page.rule ? (
            <>
              <blockquote className="ai-rule">{page.rule.text}</blockquote>
              <p className="af-muted ai-rule-from">
                Found in {page.rule.foundIn}
                {page.rule.page ? `, page ${page.rule.page}` : ''}
              </p>
            </>
          ) : (
            <p className="af-muted bento-empty">No rule about AI was found in what the app has read of this course. Ask your instructor before you rely on it.</p>
          )}
        </BentoCard>
        {more}
    </div>
  )
}

function UnitRow({ unit: u, open }: { unit: CoursePageUnit; open: boolean }): React.JSX.Element {
  const counts = [u.files.length ? `${u.files.length} file${u.files.length === 1 ? '' : 's'}` : '', u.work.length ? `${u.work.length} to do` : ''].filter(Boolean).join(' · ')
  return (
    <details className="unit" open={open}>
      <summary className="unit-head">
        <span className="unit-title">{u.title}</span>
        <span className="unit-meta">{counts}</span>
        <ShareBar value={u.progress} label={`Progress in ${u.title}`} />
        <span className="unit-percent">{u.concepts > 0 ? `${percentOf(u.progress)}%` : 'No practice yet'}</span>
      </summary>
      <div className="unit-body">
        {u.files.length > 0 && (
          <ul className="unit-files" aria-label={`Files in ${u.title}`}>
            {u.files.map((f) => (
              <li key={f.id}>
                <span className="unit-file-name">{f.title}</span>
                {f.read && <span className="af-muted"> · read</span>}
              </li>
            ))}
          </ul>
        )}
        {u.work.length > 0 && (
          <ul className="unit-work" aria-label={`Work in ${u.title}`}>
            {u.work.map((w) => (
              <li key={w.key}>
                <span className="unit-work-name">{w.title}</span>
                <span className="af-muted">
                  {WORK_KIND_WORDS[w.kind]}
                  {w.dueAt ? ` · due ${shortDate(w.dueAt)}` : ''}
                </span>
                {w.score && <Pill tone="done">{scoreWords(w.score.earned, w.score.possible)}</Pill>}
              </li>
            ))}
          </ul>
        )}
        {u.files.length === 0 && u.work.length === 0 && <p className="af-muted">Nothing is listed in this unit.</p>}
      </div>
    </details>
  )
}
