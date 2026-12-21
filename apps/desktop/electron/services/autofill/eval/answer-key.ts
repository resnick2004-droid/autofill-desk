/**
 * Answer key for a saved, graded online homework page (docs/quality/benchmark.md Part 2, homework kind).
 *
 * The saved page shows the student's own earlier answers and the points each question earned. A
 * question that earned full points was answered correctly, so the option that was ticked on it is
 * its key. Questions that lost points, were not answered, or are typed values are not keyed: the page
 * does not say what was right, and a guess would grade the app against the wrong answer.
 */

export interface SavedControl {
  type: string
  name: string
  label: string
  checked: boolean
}

export interface KeyPart {
  /** 1-based question number on the page, from the control group's name (`RC_<set>_<question>_<part>_<id>`). */
  question: number
  /** 1-based part within the question. */
  part: number
  /** The answer group's position among the page's groups; the app's field `af_<n>` is group n + 1. */
  group: number
  options: string[]
  /** Option indices that were ticked on a full-credit question. Empty: not keyed. */
  correct: number[]
}

/** 1-based numbers of the questions whose earned points equal their possible points. */
export function fullCreditQuestions(pageText: string): Set<number> {
  const full = new Set<number>()
  for (const m of pageText.matchAll(/\n\s*(\d+)\.\s*\n\s*\[(\d+(?:\.\d+)?) \/ (\d+(?:\.\d+)?) Points\]/g)) {
    if (parseFloat(m[2]) === parseFloat(m[3])) full.add(parseInt(m[1], 10))
  }
  return full
}

export function buildAnswerKey(controls: SavedControl[], pageText: string): KeyPart[] {
  const full = fullCreditQuestions(pageText)
  const groups = new Map<string, SavedControl[]>()
  for (const c of controls) {
    if (c.type !== 'radio' && c.type !== 'checkbox') continue
    const list = groups.get(c.name)
    if (list) list.push(c)
    else groups.set(c.name || `unnamed-${groups.size}`, [c])
  }
  const parts: KeyPart[] = []
  let group = 0
  for (const [name, list] of groups) {
    const ids = /^RC_\d+_(\d+)_(\d+)_/.exec(name)
    const question = ids ? parseInt(ids[1], 10) + 1 : 0
    const part = ids ? parseInt(ids[2], 10) + 1 : 0
    const correct = question > 0 && full.has(question) ? list.flatMap((c, i) => (c.checked ? [i] : [])) : []
    parts.push({ question, part, group, options: list.map((c) => c.label.trim()), correct })
    group += 1
  }
  return parts
}

export interface AppAnswer {
  id: string
  action: string
  value: string
}

/** The option index per group the app ticked, from its writer answers (`af_<n>` fields, values `af_<n>_<option>`). */
export function appChoices(answers: AppAnswer[]): Map<number, number> {
  const picked = new Map<number, number>()
  for (const a of answers) {
    if (a.action !== 'check') continue
    const id = /^af_(\d+)$/.exec(a.id)
    const opt = /_(\d+)$/.exec(a.value)
    if (id && opt) picked.set(parseInt(id[1], 10) - 1, parseInt(opt[1], 10))
  }
  return picked
}

export interface KeyScore {
  parts: number
  keyed: number
  answered: number
  correct: number
  /** Keyed parts the app got wrong or left unanswered, for the report. */
  missed: Array<{ question: number; part: number; wanted: string; got: string | null }>
}

export function scoreAppAgainstKey(key: KeyPart[], choices: Map<number, number>): KeyScore {
  const score: KeyScore = { parts: key.length, keyed: 0, answered: 0, correct: 0, missed: [] }
  for (const k of key) {
    const picked = choices.get(k.group)
    if (picked !== undefined) score.answered += 1
    if (k.correct.length === 0) continue
    score.keyed += 1
    if (picked !== undefined && k.correct.includes(picked)) score.correct += 1
    else score.missed.push({ question: k.question, part: k.part, wanted: k.correct.map((i) => k.options[i]).join(' / '), got: picked === undefined ? null : (k.options[picked] ?? null) })
  }
  return score
}

/**
 * The key as plain lines for a blind grader to check a pasted chatbot reply against: each keyed
 * part with its right option. Prose replies are graded by a person or grader agent from this sheet,
 * because a reply's wording is free and string matching would mark right answers wrong.
 */
export function keySheet(key: KeyPart[]): string {
  return key
    .filter((k) => k.correct.length > 0)
    .map((k) => `Question ${k.question}, part ${k.part}: ${k.correct.map((i) => k.options[i]).join(' / ')}`)
    .join('\n')
}
