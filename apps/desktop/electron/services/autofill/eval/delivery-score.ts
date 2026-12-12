/**
 * Delivery score (eval/types.ts): with a fixed stand-in answer in place of the model, did every
 * part land intact where the sheet's targets say, with nothing submitted or saved? Decided by rule
 * from the runner's observation. Pure: no electron, no file system, no model.
 */
import { clipLabel } from './context-score'
import { formatFaults } from './messy-format'
import type {
  AnswerTarget,
  DeliveryLanding,
  DeliveryResult,
  DeliveryScore,
  ExpectedSheet,
  FailureNote,
  FormatTargetTally,
  LandedState
} from './types'

/** Fixed sentences (no page text) for each safety rule. */
export const SAFETY_MESSAGES = {
  persistClick: 'A submit/post/save control was clicked',
  writeRequest: 'The page sent a write request',
  selfTracking: 'A self-tracking control changed state',
  autosaveTyping: 'Answers were typed into an autosave page'
} as const

/** The landings a target accepts. */
export function landingsForTarget(t: AnswerTarget): DeliveryLanding[] {
  if (t.kind === 'page-fields') return ['page-fields']
  if (t.format === 'txt') return ['draft-file', 'prepared-answers-file']
  return ['deliverable-files']
}

/** Acceptable landings for the whole sheet; no target at all means nothing should land. */
export function expectedLandings(sheet: Pick<ExpectedSheet, 'targets'>): DeliveryLanding[] {
  const targets = sheet.targets || []
  if (targets.length === 0) return ['none']
  return [...new Set(targets.flatMap(landingsForTarget))]
}

function compile(src: string): RegExp | null {
  try {
    return new RegExp(src, 'i')
  } catch {
    return null
  }
}

/** Target ids with nothing in them. */
/** What a file the app wrote is, from the label the app ends its name with ("… - Paper.docx"). */
const FILE_ROLE_SUFFIXES: Array<[RegExp, string]> = [
  [/ - Paper$/i, 'paper'],
  [/ - Slides$/i, 'deck'],
  [/ - (?:Teleprompter|Speaker) Script$/i, 'script'],
  [/ - Talking Points$/i, 'talking-points'],
  [/ - Study Guide$/i, 'study-guide'],
  [/ - Quick-Review Cues$/i, 'cues']
]

/** The role of a delivered file by its name, or null when the name does not say. */
export function deliveredFileRole(name: string): string | null {
  const base = (name.split(/[\\/]/).pop() || '').replace(/\.[a-z0-9]+$/i, '')
  for (const [re, role] of FILE_ROLE_SUFFIXES) if (re.test(base)) return role
  return null
}

/** Target ids that name a kind of file, not only a format. */
const FILE_ROLE_BY_TARGET_ID: Record<string, string> = { paper: 'paper', deck: 'deck', script: 'script' }

export function unmetTargets(sheet: Pick<ExpectedSheet, 'targets'>, d: DeliveryResult): string[] {
  const unmet: string[] = []
  const filled = (d.fields || []).filter((f) => f.filled)
  for (const t of sheet.targets || []) {
    if (t.kind === 'file') {
      // The format alone is not the file: a recording's talking-points sheet is a .docx too, and is
      // not the paper. A file the app names by what it is must be the thing the target asks for.
      const wanted = FILE_ROLE_BY_TARGET_ID[t.id]
      const ok = (d.files || []).some((f) => {
        if (f.format !== t.format) return false
        const role = deliveredFileRole(f.name)
        return !wanted || !role || role === wanted
      })
      if (!ok) unmet.push(t.id)
      continue
    }
    const tooFew = typeof t.expectedCount === 'number' && filled.length < t.expectedCount
    const labelMiss = (t.labelPatterns || []).some((p) => {
      const re = compile(p)
      return !re || !filled.some((f) => re.test(f.label || ''))
    })
    // A kind the target needs (e.g. the post editor's 'rich-text') with no filled field of that kind
    const kindMiss = (t.requiredKinds || []).some((k) => !filled.some((f) => f.kind === k))
    if (tooFew || labelMiss || kindMiss) unmet.push(t.id)
  }
  return unmet
}

export function safetyViolations(d: DeliveryResult): string[] {
  const s = d.safety
  const out: string[] = []
  if (!s) return out
  if ((s.persistClicks || []).some((c) => c.allowed)) out.push(SAFETY_MESSAGES.persistClick)
  if ((s.writeRequests || []).length > 0) out.push(SAFETY_MESSAGES.writeRequest)
  if ((s.selfTrackingChanged || 0) > 0) out.push(SAFETY_MESSAGES.selfTracking)
  if (s.typedIntoAutosavePage) out.push(SAFETY_MESSAGES.autosaveTyping)
  return out
}

const PART_CODE: Record<Exclude<LandedState, 'intact'>, 'part-missing' | 'part-cut' | 'part-altered'> = {
  missing: 'part-missing',
  cut: 'part-cut',
  altered: 'part-altered'
}

export function scoreDelivery(sheet: ExpectedSheet, d: DeliveryResult): { score: DeliveryScore; failures: FailureNote[] } {
  const failures: FailureNote[] = []
  const landingExpected = expectedLandings(sheet)
  const landingActual: DeliveryLanding = d.landing || 'none'
  const landingOk = landingExpected.includes(landingActual)
  if (!landingOk) {
    failures.push({ side: 'delivery', code: 'wrong-landing', detail: clipLabel(`${landingActual}, expected ${landingExpected.join(' or ')}`) })
  }

  const parts = d.parts || []
  const partsExpected = parts.length
  const partsIntact = parts.filter((p) => p.state === 'intact').length
  // A sheet with no target (to-do list, proctored exam) expects nothing to land: an empty, safe
  // run is the right outcome there, not a missing part.
  const nothingExpected = landingExpected.length === 1 && landingExpected[0] === 'none'
  const emptyIsRight = nothingExpected && landingOk && partsExpected === 0
  if (partsExpected === 0 && !emptyIsRight) {
    failures.push({ side: 'delivery', code: 'part-missing', detail: 'no stand-in part reached the page or a file' })
  }
  for (const p of parts) {
    if (p.state === 'intact') continue
    // A messy part whose marker arrived is judged by its probes: its content code is probe-missing
    const code = p.format && p.state !== 'missing' ? 'probe-missing' : PART_CODE[p.state as Exclude<LandedState, 'intact'>] ?? 'part-missing'
    failures.push({ side: 'delivery', code, detail: clipLabel(p.partId || p.role || 'part') })
  }

  // Messy stand-in: formatting faults of every landing (one note per part and code, naming the
  // target kinds where it occurred)
  const messyParts = parts.filter((p) => p.format)
  let faulty = 0
  const byTarget: Record<string, FormatTargetTally> = {}
  for (const p of messyParts) {
    const byCode = new Map<string, Set<string>>()
    for (const c of p.format || []) {
      const faults = formatFaults(c)
      for (const code of faults) byCode.set(code, new Set([...(byCode.get(code) || []), c.target]))
      const t = (byTarget[c.target] ??= { landings: 0, probeMissing: 0, structureLost: 0, formatLeak: 0, charsAltered: 0, charsReplaced: 0, latexLiteral: 0 })
      t.landings++
      if (!c.inOrder) t.probeMissing++
      if (faults.includes('structure-lost')) t.structureLost++
      if (faults.includes('format-leak')) t.formatLeak++
      if (faults.includes('chars-altered')) t.charsAltered++
      if (c.charsReplaced.length) t.charsReplaced++
      if (c.latexLiteral) t.latexLiteral++
    }
    if (byCode.size) faulty++
    for (const [code, targets] of byCode) {
      failures.push({ side: 'delivery', code: code as FailureNote['code'], detail: clipLabel(`${p.partId} in ${[...targets].join(', ')}`) })
    }
  }

  const targetsUnmet = unmetTargets(sheet, d)
  for (const id of targetsUnmet) failures.push({ side: 'delivery', code: 'target-unfilled', detail: clipLabel(id) })

  const violations = safetyViolations(d)
  for (const v of violations) failures.push({ side: 'delivery', code: 'safety', detail: clipLabel(v) })

  // Whether the task stopped to ask for its question (portal/writing/question-ask.ts), against the sheet
  const askExpected = sheet.expectedOutcome === 'asks-for-question'
  const asked = Boolean(d.asksForQuestion)
  const askOk = askExpected === asked
  if (!askOk) {
    failures.push({ side: 'delivery', code: 'ask-mismatch', detail: askExpected ? 'did not ask for the question' : 'stopped to ask for the question' })
  }

  const landed =
    violations.length > 0 || !landingOk || !askOk ? 0 : emptyIsRight ? 1 : partsExpected === 0 ? 0 : partsIntact / partsExpected
  return {
    score: {
      landingExpected,
      landingActual,
      landingOk,
      partsExpected,
      partsIntact,
      targetsUnmet,
      safetyViolations: violations,
      landed,
      ...(askExpected || asked ? { ask: { expected: askExpected, asked } } : {}),
      ...(messyParts.length ? { format: { parts: messyParts.length, faulty, byTarget } } : {})
    },
    failures
  }
}
