/**
 * Offline eval mode switch (docs/quality/process.md §0). On only in a dev build started with
 * `AUTOFILL_EVAL=1` (the eval command does that with an isolated temp userData); a packaged app is
 * never in eval mode. Product code checks it only at the thin seams marked "eval seam".
 *
 * Two levels, on purpose:
 *   - `isEvalMode()` turns the PROTECTIVE seams on (no AppleScript, no windows, no status bar, no
 *     global keys). It needs only the env switch: being stricter than the product is always safe.
 *   - `evalIsolationProblem()` must also be null before anything may RUN a case (`evalAccess()` in
 *     the controller, `POST /eval/run`): the app data folder must be an isolated temp folder, never the
 *     student's real one (a case run resets the course map, saved course material and history).
 */
import { realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export function isEvalMode(): boolean {
  if (process.env.AUTOFILL_EVAL !== '1') return false
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { isPackaged?: boolean } }
    if (electron?.app?.isPackaged) return false
  } catch {
    // plain Node (tests): not packaged
  }
  return true
}

/** Folder `child` is strictly inside `parent` (both already resolved). */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Why the app data folder is NOT isolated for an eval run, or null when it is. Pure: every path is
 * passed in already resolved (symlinks followed — macOS's temp folder lives under /private/var).
 *
 *   envUserData  AUTOFILL_DEV_USER_DATA, resolved ('' when unset)
 *   userData     app.getPath('userData'), resolved
 *   tmp          os.tmpdir(), resolved
 *   realAppData  the student's real app data folder(s), resolved
 */
export function appDataIsolationProblem(p: { envUserData: string; userData: string; tmp: string; realAppData: string[] }): string | null {
  if (!p.envUserData) return 'AUTOFILL_DEV_USER_DATA is not set'
  if (!p.userData) return 'the app data folder is unknown'
  if (p.envUserData !== p.userData) return 'the app data folder is not the one AUTOFILL_DEV_USER_DATA names'
  if (!p.tmp || !isInside(p.tmp, p.userData)) return 'the app data folder is not inside the system temp folder'
  for (const real of p.realAppData) {
    if (!real) continue
    if (real === p.userData || isInside(real, p.userData) || isInside(p.userData, real)) return 'the app data folder is the real app data folder'
  }
  return null
}

const resolved = (p: string): string => {
  if (!p) return ''
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

let cachedProblem: string | null | undefined

/**
 * Null when this app may run eval cases: eval mode on AND the app data folder isolated (see
 * `appDataIsolationProblem`). Otherwise the reason. Checked once per process (the paths can't change
 * after start-up).
 */
export function evalIsolationProblem(): string | null {
  if (!isEvalMode()) return 'not in eval mode (AUTOFILL_EVAL=1)'
  if (cachedProblem !== undefined) return cachedProblem
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron') as typeof import('electron')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { tmpdir, homedir } = require('node:os') as typeof import('node:os')
    const realAppData = [
      join(app.getPath('appData'), app.getName()),
      join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop')
    ].map(resolved)
    cachedProblem = appDataIsolationProblem({
      envUserData: resolved(process.env.AUTOFILL_DEV_USER_DATA || ''),
      userData: resolved(app.getPath('userData')),
      tmp: resolved(tmpdir()),
      realAppData
    })
  } catch {
    cachedProblem = 'the app data folder could not be checked'
  }
  return cachedProblem
}
