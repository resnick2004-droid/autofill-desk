import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PortalDeliverableSummary } from '@copilot/shared'
import { safeName } from '../portal/open-writing'

/**
 * Pages that save answers while you type.
 *
 * Some homework and quiz platforms store every answer a few seconds after a question is touched,
 * without any Save or Submit click (a read-only capture of a WebAssign homework page, 2026-12-10:
 * `new WA.Assignment.AutosaveManager(assignment, { delay: 10000 })`). On such a page "fill and let the
 * student review" still changes the student's saved work — which the test-phase rule forbids ("submit
 * nothing and change nothing that persists").
 *
 * This module recognises the pattern from universal signals — autosave code in the page's own
 * scripts, "saved automatically" / "saved at 12:03" status text, autosave-labelled elements. What the
 * app does there is a gate of the execution policy (policy/execution-policy.ts
 * `typeIntoAutosavingPage`): in Review First and Prepare Only the app still works out the answers
 * but doesn't type them — it saves them to a file for the student and flags the task. Prepare Only
 * takes that same path on every fillable page (`typeAnswers` off).
 */

export interface AutosaveVerdict {
  autosave: boolean
  /** Plain descriptions of what was seen (for the log and the flight recorder) */
  signals: string[]
}

/** Autosave code in the page's own (inline) scripts: an autosave object, call or setting. */
export const AUTOSAVE_SCRIPT_RE_SOURCE =
  String.raw`new\s+[\w.$]*auto-?save\w*|\b\w*auto-?save\w*\s*\(|\bauto-?save\w*["']?\s*[:=]\s*(?:true|\d|\{|["']on)`
/** Status text that says the page saves by itself. */
export const AUTOSAVE_TEXT_RE_SOURCE =
  String.raw`\b(?:all changes (?:have been )?saved|changes (?:are |were )?saved automatically|(?:your )?(?:answers?|responses?|work|progress) (?:are|is|will be|gets?) (?:saved|recorded) automatically|saved automatically|auto-?saved|draft saved|last saved(?: at| on)?)\b|\bsaved at \d{1,2}:\d{2}`

const SCRIPT_RE = new RegExp(AUTOSAVE_SCRIPT_RE_SOURCE, 'i')
const TEXT_RE = new RegExp(AUTOSAVE_TEXT_RE_SOURCE, 'i')

/** Pure classifier over what a page exposes (used by the in-page probe's output and by replays). */
export function classifyAutosaveSignals(input: {
  /** Inline script bodies (external script files aren't readable and aren't needed) */
  scripts: string[]
  /** Visible page text */
  text: string
  /** Ids/classes/attribute names of elements that look autosave-related */
  elements?: string[]
}): AutosaveVerdict {
  const signals: string[] = []
  for (const s of input.scripts) {
    const m = SCRIPT_RE.exec(s || '')
    if (m) {
      signals.push(`page script sets up autosave ("${m[0].replace(/\s+/g, ' ').slice(0, 40)}")`)
      break
    }
  }
  const t = TEXT_RE.exec((input.text || '').replace(/\s+/g, ' '))
  if (t) signals.push(`page says "${t[0].slice(0, 40)}"`)
  const el = (input.elements || []).find((e) => /auto-?save/i.test(e))
  if (el) signals.push(`autosave element (${el.slice(0, 40)})`)
  return { autosave: signals.length > 0, signals }
}

/**
 * In-page probe (single expression returning a JSON string): collects inline scripts, visible text and
 * autosave-labelled elements across same-origin iframes, then classifies them with the same patterns.
 * Read-only. `<input type="search" autosave>` (a browser search-history hint) is ignored.
 */
export function buildAutosaveProbeScript(): string {
  return `(function(){
  var SCRIPT_RE = new RegExp(${JSON.stringify(AUTOSAVE_SCRIPT_RE_SOURCE)}, 'i');
  var TEXT_RE = new RegExp(${JSON.stringify(AUTOSAVE_TEXT_RE_SOURCE)}, 'i');
  var signals = [];
  var scriptHit = '', textHit = '', elHit = '';
  function scan(doc, depth){
    if (!doc || depth > 3) return;
    try {
      var ss = doc.querySelectorAll('script:not([src])');
      for (var i = 0; i < ss.length && !scriptHit; i++) {
        var m = SCRIPT_RE.exec(String(ss[i].text || '').slice(0, 400000));
        if (m) scriptHit = m[0];
      }
    } catch (e) {}
    try {
      if (!textHit && doc.body) {
        var t = TEXT_RE.exec(String(doc.body.innerText || '').slice(0, 300000).replace(/\\s+/g, ' '));
        if (t) textHit = t[0];
      }
    } catch (e) {}
    try {
      if (!elHit) {
        var els = doc.querySelectorAll('[data-autosave],[data-auto-save],[id*="autosave" i],[class*="autosave" i],[id*="auto-save" i],[class*="auto-save" i]');
        for (var k = 0; k < els.length; k++) {
          var e = els[k];
          if (e.tagName === 'INPUT' && String(e.type).toLowerCase() === 'search') continue;
          elHit = (e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + String(e.className || '').split(/\\s+/)[0]);
          break;
        }
      }
    } catch (e) {}
    try {
      var frames = doc.querySelectorAll('iframe');
      for (var f = 0; f < frames.length; f++) {
        try { if (frames[f].contentDocument) scan(frames[f].contentDocument, depth + 1); } catch (e) {}
      }
    } catch (e) {}
  }
  scan(document, 0);
  if (scriptHit) signals.push('page script sets up autosave ("' + scriptHit.replace(/\\s+/g, ' ').slice(0, 40) + '")');
  if (textHit) signals.push('page says "' + textHit.slice(0, 40) + '"');
  if (elHit) signals.push('autosave element (' + elHit.slice(0, 40) + ')');
  return JSON.stringify({ autosave: signals.length > 0, signals: signals });
})()`
}

export function parseAutosaveVerdict(raw: string | null | undefined): AutosaveVerdict | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<AutosaveVerdict>
    if (typeof v.autosave !== 'boolean') return null
    return { autosave: v.autosave, signals: Array.isArray(v.signals) ? v.signals.map(String).slice(0, 4) : [] }
  } catch {
    return null
  }
}

export interface PreparedAnswer {
  label: string
  value: string
}

/** What a prepared answer says for a checkbox the app would have ticked. */
export const PREPARED_TICK_TEXT = 'Tick this box'

/**
 * What a prepared answer says to the student. A choice is answered inside the app by the option's
 * own id (an internal handle that means nothing on the page): the file carries the option's text
 * instead. Several chosen options (ids separated by commas, semicolons or bars) each get theirs.
 * A value that is not an option id is written as it is.
 */
export function preparedAnswerText(
  value: string,
  options?: ReadonlyArray<{ id: string; label: string }> | null,
  kind?: string
): string {
  const v = String(value ?? '').trim()
  // A single checkbox is answered by ticking it: there is no text, so the file says what to do
  if (!v && kind === 'checkbox') return PREPARED_TICK_TEXT
  if (!v || !options || options.length === 0) return v
  const byId = new Map(options.map((o) => [String(o.id), String(o.label || '').replace(/\s+/g, ' ').trim()]))
  const one = byId.get(v)
  if (one) return one
  const tokens = v.split(/\s*[,;|]\s*/).filter(Boolean)
  if (tokens.length > 1 && tokens.every((t) => byId.get(t))) return tokens.map((t) => byId.get(t)).join('; ')
  return v
}

/** Saves the answers the app worked out but didn't type, as a plain file the student can work from. */
export function savePreparedAnswers(params: {
  course: string
  title: string
  answers: PreparedAnswer[]
  signals: string[]
  baseDir?: string
  /** Why nothing was typed: the page saves as you type (default), or the student chose Prepare Only. */
  cause?: PreparedCause
}): PortalDeliverableSummary {
  const folderPath = join(
    params.baseDir || join(homedir(), 'Documents', 'AutoFill Deliverables'),
    safeName(`${params.course ? `${params.course} - ` : ''}${params.title}`)
  )
  mkdirSync(folderPath, { recursive: true })
  const path = join(folderPath, `${safeName(params.title)} - Prepared answers.txt`)
  const lines = [
    `${params.title}`,
    '',
    params.cause === 'prepare-only'
      ? 'You chose Prepare Only, so AutoFill Desk did not enter these answers on the page.'
      : 'This page saves answers as soon as they are typed, so AutoFill Desk did not enter them.',
    'Check each answer, then enter it on the page yourself.',
    '',
    ...params.answers.flatMap((a, i) => [
      `${i + 1}. ${a.label.replace(/\s+/g, ' ').trim().slice(0, 400)}`,
      `   Answer: ${a.value.trim()}`,
      ''
    ])
  ]
  writeFileSync(path, `${lines.join('\n').trimEnd()}\n`, 'utf8')
  return {
    kind: 'paper',
    folderPath,
    files: [{ label: 'Prepared answers (.txt)', path, kind: 'docx' }],
    humanSteps: ['Open the page, check each prepared answer, and enter it yourself.']
  }
}

/** Why the answers went to a file instead of the page. */
export type PreparedCause = 'autosave' | 'prepare-only'

/** The status line the student sees. */
export function autosaveHoldNote(count: number, isWriting: boolean): string {
  const what = isWriting ? 'the draft' : `${count} answer${count === 1 ? '' : 's'}`
  return `This page saves answers as soon as they're typed, so the app didn't enter anything. It prepared ${what} in a file for you to check and enter yourself.`
}

/** The status line for a Prepare Only task (same style as the autosave hold). */
export function prepareOnlyNote(count: number, isWriting: boolean): string {
  const what = isWriting ? 'the draft' : `${count} answer${count === 1 ? '' : 's'}`
  return `Prepare Only: nothing was entered on the page. The app prepared ${what} in a file for you to check and enter yourself.`
}

/** The note for whichever reason held the answers back. */
export function preparedHoldNote(cause: PreparedCause, count: number, isWriting: boolean): string {
  return cause === 'prepare-only' ? prepareOnlyNote(count, isWriting) : autosaveHoldNote(count, isWriting)
}
