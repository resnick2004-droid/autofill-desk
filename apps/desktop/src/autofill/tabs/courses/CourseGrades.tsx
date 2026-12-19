/**
 * Grades and feedback of one course (Courses → Grades and feedback): each graded item with its score and the
 * instructor's comment, as the school's course page gave them. Read only: nothing here can change a grade.
 */
import type React from 'react'
import type { CoursePageGrade } from '@copilot/shared'
import { BentoCard, Pill } from '../../components/UiPrimitives'
import { percentOf, scoreWords, shortDate } from './course-words'

export function CourseGrades({ grades }: { grades: CoursePageGrade[] }): React.JSX.Element {
  return (
    <BentoCard title="Grades and feedback" subtitle="Read from your school’s course page. The app only reads them; it never changes a grade or a comment.">
      {grades.length === 0 ? (
        <p className="af-muted bento-empty">No grades read yet. They appear here after the app checks this course and your instructor has graded something.</p>
      ) : (
        <ul className="grade-list">
          {grades.map((g) => (
            <li key={g.key} className="grade-row">
              <div className="grade-main">
                <strong className="grade-title">{g.title}</strong>
                <span className="grade-meta af-muted">{shortDate(g.gradedAt)}</span>
              </div>
              <div className="grade-score" aria-label={`Score ${percentOf(g.possible > 0 ? g.earned / g.possible : 0)} percent`}>
                {scoreWords(g.earned, g.possible)}
              </div>
              {g.fedPractice && (
                <Pill tone="study" title="This grade told the app what to practise.">
                  Used in your practice
                </Pill>
              )}
              {g.feedback ? <blockquote className="grade-feedback">{g.feedback}</blockquote> : <p className="grade-feedback grade-feedback--none af-muted">No comment from your instructor.</p>}
            </li>
          ))}
        </ul>
      )}
    </BentoCard>
  )
}
