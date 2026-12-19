/**
 * Pure run-control & cancellation helpers (`portal/mission/run-control.ts`).
 *
 * Keeps stop/cancel, abort-racing, and post-scan mission status transitions deterministic and
 * unit-testable so a cancelled sweep can never leave the UI stuck in `"Checking…"` and pressing
 * Stop immediately unwinds even when a browser tab call is stalled.
 */
import type { PortalMissionPlan } from '@copilot/shared'

export class RunAbortedError extends Error {
  readonly aborted = true
  constructor(message = 'Stopped by user.') {
    super(message)
    this.name = 'RunAbortedError'
  }
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err) return false
  if (err instanceof RunAbortedError) return true
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'RunAbortedError') return true
    if (/^(aborted|stopped)/i.test(err.message.trim())) return true
  }
  return false
}

/**
 * Races an arbitrary promise (such as a browser tab capture that does not take an AbortSignal)
 * against `signal`. Resolves immediately with `fallback` (or rejects with `RunAbortedError` when
 * `fallback` is omitted) the instant `signal` aborts.
 */
export function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // Suppress unhandled rejection from the orphaned promise if it fails later
    promise.catch(() => undefined)
    return Promise.reject(new RunAbortedError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      promise.catch(() => undefined)
      reject(new RunAbortedError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

/**
 * Races a nullable promise against `signal`, returning `null` immediately on abort instead of
 * throwing. Useful around optional browser capture calls inside sweep loops.
 */
export async function raceNullableWithAbort<T>(
  promise: Promise<T | null>,
  signal: AbortSignal
): Promise<T | null> {
  if (signal.aborted) {
    promise.catch(() => undefined)
    return null
  }
  try {
    return await raceWithAbort(promise, signal)
  } catch (err) {
    if (isAbortLikeError(err) || signal.aborted) return null
    throw err
  }
}

/**
 * Transitions a mission's status safely when a sweep/scan ends (normally, by user Stop, or via
 * error) so `status === 'scanning'` can NEVER leak into the UI and trap the header button in
 * `"Checking…"`.
 */
export function settleScanningStatus(
  mission: PortalMissionPlan | null,
  aborted: boolean
): boolean {
  if (!mission) return false
  if (mission.status !== 'scanning') return false
  mission.status = aborted ? 'stopped' : 'awaiting-approval'
  mission.currentItemId = null
  return true
}

/**
 * Immediately marks any active mission (`scanning`, `running`, or `paused`) as `'stopped'` when
 * the student presses Stop. Returns true if the mission was mutated and should be broadcast.
 */
export function stopMissionImmediately(mission: PortalMissionPlan | null): boolean {
  if (!mission) return false
  if (
    mission.status !== 'scanning' &&
    mission.status !== 'running' &&
    mission.status !== 'paused'
  ) {
    return false
  }
  mission.status = 'stopped'
  mission.currentItemId = null
  return true
}

/**
 * Waits for a sign-in condition to become true (checking `probe` immediately when `wake` is
 * triggered or every `pollMs`) until signed in, aborted, or `timeoutMs` expires. Pure/injectable.
 */
export async function waitUntilSignedIn(opts: {
  signal: AbortSignal
  probe: () => Promise<boolean>
  subscribeWake?: (onWake: () => void) => () => void
  pollMs?: number
  timeoutMs?: number
}): Promise<'signed-in' | 'aborted' | 'timeout'> {
  const pollMs = Math.max(50, opts.pollMs ?? 1500)
  const timeoutMs = Math.max(pollMs, opts.timeoutMs ?? 10 * 60_000)
  const deadline = Date.now() + timeoutMs

  let woke = false
  let wakeResolve: (() => void) | null = null
  const triggerWake = (): void => {
    woke = true
    if (wakeResolve) {
      const r = wakeResolve
      wakeResolve = null
      r()
    }
  }
  const unsubscribe = opts.subscribeWake ? opts.subscribeWake(triggerWake) : () => undefined

  try {
    while (!opts.signal.aborted && Date.now() < deadline) {
      woke = false
      const ok = await raceNullableWithAbort(
        opts.probe().catch(() => false),
        opts.signal
      )
      if (opts.signal.aborted) return 'aborted'
      if (ok) return 'signed-in'
      if (woke) continue

      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise<void>((resolve) => {
        if (opts.signal.aborted || woke) return resolve()
        const onAbort = (): void => {
          clearTimeout(timer)
          wakeResolve = null
          resolve()
        }
        const timer = setTimeout(() => {
          opts.signal.removeEventListener('abort', onAbort)
          wakeResolve = null
          resolve()
        }, Math.min(pollMs, remaining))
        wakeResolve = () => {
          clearTimeout(timer)
          opts.signal.removeEventListener('abort', onAbort)
          resolve()
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    return opts.signal.aborted ? 'aborted' : 'timeout'
  } finally {
    unsubscribe()
  }
}

