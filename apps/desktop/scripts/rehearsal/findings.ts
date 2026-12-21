/**
 * What a rehearsal logs: every error, dead end, unclear word, silent wait over two minutes and
 * free-tier stop (NOT-38 part rehearsal). Pure, so tests can feed it real page text and app log lines.
 */
export type FindingKind = 'error' | 'dead-end' | 'unclear-word' | 'silent-wait' | 'free-tier-stop'

export interface Finding {
  kind: FindingKind
  where: string
  text: string
  /** A free-tier stop that told the student plainly and resumed is logged but is not a failure. */
  accepted?: boolean
}

/** Words a student never meets in the app's own screens; the app's own plain names for things are fine. */
const UNCLEAR = /\b(engine|failover|payload|undefined|nan|exception|stack ?trace|errno|econn\w*|etimedout|json|http ?\d{3}|api[ _]key|bearer)\b|\[object|\bnull\b|resource_exhausted|\b[45]\d\d\b (?:error|status)/i

/**
 * Unclear or machine words on one screen; the text of the page the student is reading, not the school's pages.
 * `courseText`: a Study screen, where a long line is a sentence of the course's own material ("the steam
 * engine of information societies"), not a word of the app's; short lines (buttons, notes, headings) still count.
 */
export function unclearWords(screenText: string, courseText = false): string[] {
  const found = new Set<string>()
  for (const line of screenText.split('\n')) {
    if (courseText && line.length > 80) continue
    const m = line.match(UNCLEAR)
    if (m) found.add(line.trim().slice(0, 140))
  }
  return [...found]
}

const APP_ERROR = /\b(uncaught|unhandled ?rejection|TypeError|ReferenceError|RangeError|SyntaxError)\b|\[ERROR\]|\bERROR\b/

/** App log lines (stdout and stderr) that are errors; graphics-driver chatter and the app's own writing scorecard (which logs a miss at ERROR level; the student reads the same miss in the task's note) are not. */
export function errorLines(lines: string[]): string[] {
  return lines.filter((l) => APP_ERROR.test(l) && !/GPU|gpu_|ssl_client_socket|Autofill\.|DevTools|dbus|IMKCFRunLoop|\[Scorecard\]/i.test(l))
}

const FREE_TIER = /allowance|used up|free key|resets? in|works again tomorrow|slow down|paused/i

export function isFreeTierStop(screenText: string, logLine = ''): boolean {
  return FREE_TIER.test(screenText.split('\n').filter((l) => !/A free key covers roughly/.test(l)).join('\n')) || /used up for today/.test(logLine)
}

export class FindingLog {
  readonly all: Finding[] = []
  add(f: Finding): void {
    if (!this.all.some((x) => x.kind === f.kind && x.where === f.where && x.text === f.text)) this.all.push(f)
  }
  get failures(): Finding[] {
    return this.all.filter((f) => !f.accepted)
  }
  toMarkdown(): string {
    if (this.all.length === 0) return 'No errors, dead ends, unclear words, silent waits or free-tier stops.\n'
    return this.all.map((f) => `- [${f.kind}${f.accepted ? ', accepted' : ''}] ${f.where}: ${f.text}`).join('\n') + '\n'
  }
}

/** Tracks "nothing on screen changed" and says when that has lasted over two minutes while the app was busy. */
export class SilenceWatch {
  private last = ''
  private since = 0
  static readonly LIMIT_MS = 120_000
  constructor(private readonly now: () => number = Date.now) {}
  /** `signature` = what a student sees move (page text + progress); true once it sat still past the limit. */
  sample(signature: string): boolean {
    const t = this.now()
    if (signature !== this.last) {
      this.last = signature
      this.since = t
      return false
    }
    return t - this.since > SilenceWatch.LIMIT_MS
  }
  reset(): void {
    this.last = ''
    this.since = 0
  }
}
