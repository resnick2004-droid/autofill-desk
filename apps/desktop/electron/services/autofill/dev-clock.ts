/**
 * A clock the dev harness can move forward, so a rehearsal can live a week of study days in
 * minutes. Only the Study service reads it (its plans, reviews and streaks run on its `now`);
 * the portal, the page and the window keep real time. A packaged app never moves it: the
 * harness that calls `advanceDevClockDays` starts only in an unpackaged build.
 */
const DAY_MS = 24 * 60 * 60 * 1000
let offsetMs = 0

export function devNow(): number {
  return Date.now() + offsetMs
}

export function advanceDevClockDays(days: number): number {
  if (!Number.isFinite(days) || days < 0 || days > 400) throw new Error('days must be between 0 and 400')
  offsetMs += Math.round(days * DAY_MS)
  return devNow()
}

export function resetDevClock(): void {
  offsetMs = 0
}
