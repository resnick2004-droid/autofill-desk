/**
 * The Study tab's words (PLAN.md S5): what a level, a block, a card and a date are called on
 * screen. Plain student words in one place; no screen spells its own.
 */
import type { StudyBlockKind, StudyCardFormat, StudyCourseType, StudyExamView, StudyMasteryLevel, StudyOverview, StudyRecall, StudyTopicWhy } from '@copilot/shared'

export const LEVEL_WORDS: Record<StudyMasteryLevel, string> = { unseen: 'Not studied yet', shaky: 'Needs work', solid: 'Solid' }
export const LEVEL_CHIP: Record<StudyMasteryLevel, string> = { unseen: 'chip', shaky: 'chip chip--warn', solid: 'chip chip--ok' }
export const BLOCK_WORDS: Record<StudyBlockKind, string> = { learn: 'Learn', review: 'Look again', 'final-review': 'Final review' }
export const FORMAT_WORDS: Record<StudyCardFormat, string> = {
  explain: 'Read',
  'worked-example': 'Worked example',
  'practice-problem': 'Try it yourself',
  flashcard: 'Flashcard',
  'compare-arguments': 'Two views',
  quiz: 'Fill the gap'
}
/** What a card asks the student to do before looking; nothing for a card that only shows. */
export const FORMAT_ASK: Record<StudyCardFormat, string> = {
  explain: '',
  'worked-example': '',
  'practice-problem': 'Work it out, or write it down from memory, before you look.',
  flashcard: 'Say what it means before you look.',
  'compare-arguments': 'Where do these two part ways?',
  quiz: 'What goes in the gap?'
}
export const WHY_WORDS: Record<StudyTopicWhy, string> = { forgetting: 'Slipping', new: 'New', due: 'Time for another look', 'keep-fresh': 'Keeping fresh' }
export const COURSE_TYPE_WORDS: Record<StudyCourseType, string> = {
  quant: 'Mostly problems to solve: sessions lean on worked examples and practice.',
  seminar: 'Mostly reading and argument: sessions put the positions side by side.',
  memorization: 'Mostly terms to know: sessions lean on flashcards and quick questions.',
  mixed: 'A mix of ideas, terms and problems.'
}

/** What the student says after a card that asked something, and after one that only showed. */
export const ASKED_ANSWERS: Array<{ recall: StudyRecall; label: string }> = [
  { recall: 'again', label: "Didn't know it" },
  { recall: 'hard', label: 'Barely' },
  { recall: 'good', label: 'Knew it' },
  { recall: 'easy', label: 'Easy' }
]
export const READ_ANSWERS: Array<{ recall: StudyRecall; label: string }> = [
  { recall: 'again', label: 'Not clear yet' },
  { recall: 'good', label: 'Makes sense' }
]

const localDate = (day: string): Date => {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number)
  return new Date(y || 1970, (m || 1) - 1, d || 1)
}

const wholeDays = (from: string, to: string): number => Math.round((localDate(to).getTime() - localDate(from).getTime()) / 86_400_000)

/** "Today", "Tomorrow", "Mon 18 Dec" (in the computer's own language and order). */
export function dayWords(day: string, today: string): string {
  const n = wholeDays(today, day)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(localDate(day))
}

/** "Fri 22 Dec, 10:00" from "YYYY-MM-DDTHH:MM"; the time is left out when the exam has none. */
export function examWhenWords(at: string): string {
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(localDate(at))
  const time = /T(\d{2}):(\d{2})/.exec(at)
  if (!time || (time[1] === '00' && time[2] === '00') || (time[1] === '23' && time[2] === '59')) return date
  const when = localDate(at)
  when.setHours(Number(time[1]), Number(time[2]))
  return `${date}, ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(when)}`
}

export function countdownWords(daysLeft: number): string {
  if (daysLeft <= 0) return 'Today'
  if (daysLeft === 1) return 'Tomorrow'
  return `In ${daysLeft} days`
}

/** "45 min", "1 h", "1 h 30 min". */
export function minutesWords(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m < 60) return `${m} min`
  return m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** "25% of your grade", or nothing when the syllabus does not say. */
export const weightWords = (exam: Pick<StudyExamView, 'weight'>): string => (exam.weight ? `${Math.round(exam.weight * 100)}% of your grade` : '')

export const EXAM_SOURCE_WORDS: Record<StudyExamView['source'], string> = { checklist: 'From your to-do list', course: 'From your course page', syllabus: 'From the syllabus', manual: 'Added by you' }

/**
 * The one line Automate shows about studying: the nearest exam inside two weeks, with what is
 * planned for today. null when nothing is near (the line is not shown at all).
 */
export function studyPromptOf(overview: StudyOverview | null): { examId: string; text: string } | null {
  const exam = [...(overview?.exams ?? [])].sort((a, b) => a.at.localeCompare(b.at)).find((e) => e.daysLeft <= 14)
  if (!overview || !exam) return null
  const todayMinutes = overview.agenda.filter((a) => !a.block.done).reduce((sum, a) => sum + a.block.minutes, 0)
  const when = exam.daysLeft <= 0 ? 'is today' : exam.daysLeft === 1 ? 'is tomorrow' : `is in ${exam.daysLeft} days`
  const today = todayMinutes > 0 ? ` ${minutesWords(todayMinutes)} of study planned for today.` : ''
  return { examId: exam.id, text: `${exam.title} (${exam.course}) ${when}.${today}` }
}
