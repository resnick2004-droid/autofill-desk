/**
 * Where the files the app makes for the student go: one root folder, read in one place.
 *
 * The student's copy is `~/Documents/AutoFill Deliverables`. A launcher that runs the app for a
 * test (the simulated student, the eval) points `AUTOFILL_DELIVERABLES_DIR` at a throwaway folder,
 * so test files never land in the student's Documents. The eval's per-case `baseDir` still wins
 * where a caller passes one.
 */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export const DELIVERABLES_DIR_ENV = 'AUTOFILL_DELIVERABLES_DIR'

/** The deliverables root: the env override when it is an absolute path, else the student's Documents folder. */
export function deliverablesRoot(env: NodeJS.ProcessEnv = process.env): string {
  const set = String(env[DELIVERABLES_DIR_ENV] || '').trim()
  if (set && isAbsolute(set)) return resolve(set)
  return join(homedir(), 'Documents', 'AutoFill Deliverables')
}
