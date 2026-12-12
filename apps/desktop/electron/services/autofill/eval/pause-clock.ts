/**
 * Rate-limit pause time of an eval run (docs/quality/process.md §0). Record mode reaches the real
 * model, whose free tier pauses and resumes on a rate limit (AGENTS.md principle 6); that pause is
 * not the app's work, so it must not count toward a case's time limit. Pure: the clock is injected.
 */
export class PauseClock {
  private active = 0
  private since = 0
  private total = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** A pause started (pauses may overlap: parallel calls each waiting; counted once). */
  begin(): void {
    if (this.active++ === 0) this.since = this.now()
  }

  /** A pause ended. */
  end(): void {
    if (this.active === 0) return
    if (--this.active === 0) this.total += this.now() - this.since
  }

  /** Paused time so far, the pause under way included. */
  pausedMs(): number {
    return this.total + (this.active > 0 ? this.now() - this.since : 0)
  }
}

/**
 * Waits for `p` to settle, but at most `limitMs` of time NOT spent paused. Resolves true when the
 * limit was reached first (p is left running), false when p settled (either way).
 */
export async function settleWithinActive(
  p: Promise<unknown>,
  limitMs: number,
  clock: PauseClock,
  opts: { now?: () => number; tickMs?: number } = {}
): Promise<boolean> {
  const now = opts.now ?? Date.now
  const tick = opts.tickMs ?? 500
  const start = now()
  const pausedAtStart = clock.pausedMs()
  let settled = false
  void p.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  for (;;) {
    if (settled) return false
    if (now() - start - (clock.pausedMs() - pausedAtStart) >= limitMs) return true
    let timer: ReturnType<typeof setTimeout> | null = null
    await Promise.race([
      p.then(
        () => undefined,
        () => undefined
      ),
      new Promise<void>((r) => {
        timer = setTimeout(r, tick)
      })
    ])
    if (timer) clearTimeout(timer)
  }
}
