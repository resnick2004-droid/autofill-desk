/**
 * Problem report (PLAN.md G3): recent crash logs and the app's recent activity, made safe to share.
 * The crash guard strips keys, sign-in tokens, web-address queries and the home folder's user name
 * (`buildSanitizedProblemReport`). On top of that, across the whole report: every web address
 * (its site names the school), and every name the app knows (the student's, each course's, each
 * task's, each portal's and its site); in the activity log also every quoted span, since it quotes
 * file names and page text. Crash logs keep their error text otherwise. The student reads the
 * report first and sends it themselves: nothing here goes online.
 *
 * No Electron import, so the tests call it directly.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AutoFillLogEntry, ProblemReportPreview, SavedProblemReport } from '@copilot/shared'
import { buildSanitizedProblemReport, redactCrashText } from '../crash-guard'

/** Stands where quoted text or a known name was. */
export const LEFT_OUT = '…'
/** Stands where a web address was. */
export const ADDRESS_LEFT_OUT = '[web address]'
/** Shorter names are ordinary words more often than names. */
const MIN_NAME_CHARS = 3

/** Quoted spans in any of the usual quote pairs, emptied: “Week 1 Response” → “…”. */
export function withoutQuotedText(line: string): string {
  return line
    .replace(/"(?:[^"\\\r\n]|\\.)+"/g, `"${LEFT_OUT}"`)
    .replace(/“[^”\r\n]+”/g, `“${LEFT_OUT}”`)
    .replace(/‘[^’\r\n]+’/g, `‘${LEFT_OUT}’`)
    .replace(/«[^»\r\n]+»/g, `«${LEFT_OUT}»`)
    .replace(/„[^“”\r\n]+[“”]/g, `„${LEFT_OUT}“`)
    .replace(/「[^」\r\n]+」/g, `「${LEFT_OUT}」`)
}

/** Every http(s) and ws(s) address, whole: its site names the school. */
export function withoutAddresses(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"'<>`()[\]{}]+/gi, ADDRESS_LEFT_OUT)
}

/**
 * The names to hide, longest first: each name whole and its parts split at " - ", ":", "|", "/",
 * "(" or ")" ("HIST 210 - Maritime Trade" also hides "HIST 210"), and a web address's site.
 */
export function namesToHide(raw: readonly (string | undefined | null)[]): string[] {
  const out = new Set<string>()
  const add = (t: string): void => {
    const c = t.replace(/\s+/g, ' ').trim()
    if (c.length >= MIN_NAME_CHARS) out.add(c)
  }
  for (const r of raw) {
    const t = (r || '').trim()
    if (!t) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) {
      try {
        add(new URL(t).hostname)
      } catch {}
      continue
    }
    add(t)
    for (const part of t.split(/\s+[-–—]\s+|[:|/()]/)) add(part)
  }
  return Array.from(out).sort((a, b) => b.length - a.length)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Each name, in any letter case, with its spaces matching any run of spaces. */
export function withoutNames(text: string, names: readonly string[]): string {
  let out = text
  for (const n of names) {
    const re = new RegExp(escapeRe(n).replace(/ /g, '\\s+'), 'giu')
    out = out.replace(re, LEFT_OUT)
  }
  return out
}

export interface ProblemReportInput {
  crashLogDir: string
  appVersion: string
  logs: readonly AutoFillLogEntry[]
  /** Names the app knows: the student's, courses, tasks, portals, the school's addresses */
  privateNames: readonly (string | undefined | null)[]
}

export function buildProblemReport(input: ProblemReportInput): ProblemReportPreview {
  const recentLogs = input.logs.map(
    (e) => `${new Date(e.timestamp).toISOString()} ${String(e.level).toUpperCase()} ${withoutQuotedText(redactCrashText(e.message))}`
  )
  const report = buildSanitizedProblemReport({ logDir: input.crashLogDir, appVersion: input.appVersion, recentLogs })
  const text = withoutNames(withoutAddresses(report), namesToHide(input.privateNames))
  return { text, bytes: Buffer.byteLength(text, 'utf8') }
}

/** `AutoFill-Desk-problem-report-2026-12-19-0412.txt` (local time). */
export function problemReportFileName(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `AutoFill-Desk-problem-report-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.txt`
}

/** The path with the home folder shown as ~ (what the student sees). */
export function shownPath(path: string, home = homedir()): string {
  return home && path.startsWith(home) ? '~' + path.slice(home.length) : path
}

/** Writes the report into `dir`, readable by this user only. */
export function saveProblemReport(text: string, dir: string, now = new Date()): SavedProblemReport & { path?: string } {
  try {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, problemReportFileName(now))
    writeFileSync(path, text, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(path, 0o600)
    } catch {
      // Windows keeps its own permissions
    }
    return { ok: true, path, shownPath: shownPath(path) }
  } catch (err) {
    return { ok: false, error: `The report could not be saved: ${err instanceof Error ? err.message : String(err)}` }
  }
}
