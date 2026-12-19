/**
 * The practice habit: minutes of practice today and a streak of practice days. The two are kept
 * apart (NOT-10 answer): a streak day is any practice at all, the daily goal only fills a bar.
 * A day nothing was due neither adds to the streak nor breaks it, so a quiet week costs nothing.
 * No `electron` import.
 */
import type { StudyHabitView } from '@copilot/shared'
import { addDays, dayOf } from '../study-planner'

/** How long one practice answer is taken to last, with reading the explanation. */
export const SECONDS_PER_ANSWER = 45

/** Local "YYYY-MM-DD" of each answer, counted. */
export function answersByDay(times: readonly number[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of times) {
    const day = dayOf(t)
    out[day] = (out[day] ?? 0) + 1
  }
  return out
}

/**
 * `dueOn(day)`: something was planned for that day (an exam's study block). Walking back from today,
 * a practised day counts, an unpractised day that was due ends the streak, and today itself never
 * ends it (the day is still open).
 */
export function habitOf(input: { answers: Record<string, number>; today: string; dueOn: (day: string) => boolean; goalMinutes: number }): StudyHabitView {
  const { answers, today } = input
  const practiced = (d: string): boolean => (answers[d] ?? 0) > 0
  const first = Object.keys(answers).filter((d) => practiced(d)).sort()[0]
  let streakDays = 0
  if (first) {
    // Back from today to the first practice (a year at most)
    for (let d = today, n = 0; d >= first && n < 400; d = addDays(d, -1), n++) {
      if (practiced(d)) streakDays++
      else if (d !== today && input.dueOn(d)) break
    }
  }
  return {
    streakDays,
    practicedToday: practiced(today),
    paused: !input.dueOn(today),
    minutesToday: Math.round(((answers[today] ?? 0) * SECONDS_PER_ANSWER) / 60),
    goalMinutes: input.goalMinutes
  }
}
