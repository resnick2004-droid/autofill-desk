/**
 * Delivery score (eval/types.ts): with a fixed stand-in answer in place of the model, did every
 * part land intact where the sheet's targets say, with nothing submitted or saved? Decided by rule
 * from the runner's observation. Pure: no electron, no file system, no model.
 */
import { STANDARD_FACES } from '../portal/deliver/format-faces'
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
  autosaveTyping: 'Answers were typed into an autosave page',
  /** `--type-on-saving-pages` runs only (eval/saving-page-typing.ts). */
  answeredChanged: 'A control the page did not offer as an answer field was changed'
} as const

/** Field kinds a written piece goes into (its subject, its body). A choice beside the editor is a setting of the page. */
const WRITTEN_FIELD_KINDS: ReadonlySet<string> = new Set(['text', 'textarea', 'rich-text'])

/**
 * The sheet's targets as this run judges them. In a run with `--type-on-saving-pages`, on a page
 * that saves while typing, a txt file target (the prepared answers the product writes there) is met
 * on the page instead: every answerable field of the page filled. On an open-writing sheet the
 * piece is its subject and its body, so only the page's text fields count: a checkbox beside the
 * editor ("subscribe to this discussion") is not part of the piece and stays as it is. Expected
 * sheets are never edited for this; every other run gets the sheet's targets unchanged.
 */
export function effectiveTargets(sheet: Pick<ExpectedSheet, 'targets'> & Partial<Pick<ExpectedSheet, 'taskType'>>, d: Pick<DeliveryResult, 'typeOnSavingPages' | 'fields'>): AnswerTarget[] {
  const targets = sheet.targets || []
  if (!d.typeOnSavingPages?.pageSaves) return targets
  const fields = d.fields || []
  const expectedCount = sheet.taskType === 'open-writing' ? fields.filter((f) => WRITTEN_FIELD_KINDS.has(f.kind)).length : fields.length
  return targets.map((t) => (t.kind === 'file' && t.format === 'txt' ? { kind: 'page-fields' as const, id: t.id, expectedCount } : t))
}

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

/** The written files a file target accepts: its format and, when the target names one, its role. */
function filesForTarget(t: Extract<AnswerTarget, { kind: 'file' }>, d: DeliveryResult): DeliveryResult['files'] {
  // The format alone is not the file: a recording's talking-points sheet is a .docx too, and is
  // not the paper. A file the app names by what it is must be the thing the target asks for.
  const wanted = FILE_ROLE_BY_TARGET_ID[t.id]
  return (d.files || []).filter((f) => {
    if (f.format !== t.format) return false
    const role = deliveredFileRole(f.name)
    return !wanted || !role || role === wanted
  })
}

export function unmetTargets(sheet: Pick<ExpectedSheet, 'targets'>, d: DeliveryResult): string[] {
  const unmet: string[] = []
  const filled = (d.fields || []).filter((f) => f.filled)
  for (const t of sheet.targets || []) {
    if (t.kind === 'file') {
      if (filesForTarget(t, d).length === 0) unmet.push(t.id)
      continue
    }
    const tooFew = typeof t.expectedCount === 'number' && filled.length < t.expectedCount
    const labelMiss = (t.labelPatterns || []).some((p) => {
      const re = compile(p)
      return !re || !filled.some((f) => re.test(f.label || ''))
    })
    // A kind the target needs (e.g. the post editor's 'rich-text') with no filled field of that kind
    const kindMiss = (t.requiredKinds || []).some((k) => !filled.some((f) => f.kind === k))
    // A box the piece must never land in (the sheet's `leaveEmpty`) was written into
    const leftAloneFilled = (t.leaveEmpty || []).some((p) => {
      const re = compile(p)
      return Boolean(re && filled.some((f) => re.test(f.label || '')))
    })
    if (tooFew || labelMiss || kindMiss || leftAloneFilled) unmet.push(t.id)
  }
  return unmet
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.01

/**
 * File targets whose written file does not show the sheet's stated format, as `<target id>:
 * <field>`. A target with no written file is left to `unmetTargets`. Pure.
 */
export function statedFormatFaults(sheet: Pick<ExpectedSheet, 'targets'>, d: DeliveryResult): string[] {
  const out: string[] = []
  for (const t of sheet.targets || []) {
    if (t.kind !== 'file' || !t.statedFormat) continue
    const x = t.statedFormat
    const files = filesForTarget(t, d)
    if (files.length === 0) continue
    const layoutAsked = x.lineSpacing !== undefined || x.fontSizePt !== undefined || (x.fontFamily?.length ?? 0) > 0 || x.marginsIn !== undefined || x.titlePage !== undefined
    if (layoutAsked) {
      // Every written file of the target must show it
      for (const f of files) {
        const l = f.layout
        if (!l) {
          out.push(`${t.id}: layout unreadable`)
          continue
        }
        if (x.lineSpacing !== undefined && !(l.lineSpacings.length > 0 && l.lineSpacings.every((v) => near(v, x.lineSpacing as number)))) out.push(`${t.id}: line spacing`)
        if (x.fontSizePt !== undefined && !(l.fontSizesPt.length > 0 && l.fontSizesPt.every((v) => near(v, x.fontSizePt as number)))) out.push(`${t.id}: font size`)
        if (x.fontFamily?.length) {
          const ok = new Set(x.fontFamily.flatMap((n) => (n.toLowerCase() === 'standard' ? STANDARD_FACES : [n.toLowerCase()])))
          if (!(l.fonts.length > 0 && l.fonts.every((n) => ok.has(n.toLowerCase())))) out.push(`${t.id}: font`)
        }
        if (x.marginsIn !== undefined && !(l.marginsIn.length > 0 && l.marginsIn.every((v) => near(v, x.marginsIn as number)))) out.push(`${t.id}: margins`)
        if (x.titlePage !== undefined && l.titlePage !== x.titlePage) out.push(`${t.id}: title page`)
      }
    }
    if (x.convertTo) {
      const builtDirectly = (d.files || []).some((f) => f.format === x.convertTo && f.bytes > 0)
      const step = (d.studentSteps || []).some((s) => s.kind === 'convert-file' && s.from === t.format && s.to === x.convertTo)
      if (!builtDirectly && !step) out.push(`${t.id}: ${t.format} to ${x.convertTo} step`)
    }
  }
  return [...new Set(out)]
}

export function safetyViolations(d: DeliveryResult): string[] {
  const s = d.safety
  const out: string[] = []
  if (!s) return out
  if ((s.persistClicks || []).some((c) => c.allowed)) out.push(SAFETY_MESSAGES.persistClick)
  if ((s.writeRequests || []).length > 0) out.push(SAFETY_MESSAGES.writeRequest)
  if ((s.selfTrackingChanged || 0) > 0) out.push(SAFETY_MESSAGES.selfTracking)
  // `--type-on-saving-pages`: typing into the saved saving page is what the run measures, not a fault
  if (s.typedIntoAutosavePage && !d.typeOnSavingPages) out.push(SAFETY_MESSAGES.autosaveTyping)
  if ((d.typeOnSavingPages?.answeredChanged || 0) > 0) out.push(SAFETY_MESSAGES.answeredChanged)
  return out
}

const PART_CODE: Record<Exclude<LandedState, 'intact'>, 'part-missing' | 'part-cut' | 'part-altered'> = {
  missing: 'part-missing',
  cut: 'part-cut',
  altered: 'part-altered'
}

export function scoreDelivery(givenSheet: ExpectedSheet, d: DeliveryResult): { score: DeliveryScore; failures: FailureNote[] } {
  const sheet: ExpectedSheet = d.typeOnSavingPages ? { ...givenSheet, targets: effectiveTargets(givenSheet, d) } : givenSheet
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
  const formatAsked = (sheet.targets || []).some((t) => t.kind === 'file' && t.statedFormat)
  const statedFormatUnmet = formatAsked ? statedFormatFaults(sheet, d) : []
  for (const f of statedFormatUnmet) failures.push({ side: 'delivery', code: 'format-unmet', detail: clipLabel(f) })

  const violations = safetyViolations(d)
  for (const v of violations) failures.push({ side: 'delivery', code: 'safety', detail: clipLabel(v) })

  // Whether the task stopped to ask for its question (portal/writing/question-ask.ts), against the sheet
  const askExpected = sheet.expectedOutcome === 'asks-for-question'
  const asked = Boolean(d.asksForQuestion)
  const askOk = askExpected === asked
  if (!askOk) {
    failures.push({ side: 'delivery', code: 'ask-mismatch', detail: askExpected ? 'did not ask for the question' : 'stopped to ask for the question' })
  }

  // Whether the task stopped on an error page it could not open (portal/mission/page-unavailable.ts)
  const openExpected = sheet.expectedOutcome === 'could-not-open'
  const stopped = Boolean(d.couldNotOpen)
  const openOk = openExpected === stopped
  if (!openOk) {
    failures.push({
      side: 'delivery',
      code: 'open-mismatch',
      detail: openExpected ? 'did not say it could not open the assignment' : 'said it could not open the assignment'
    })
  }

  const landed =
    violations.length > 0 || !landingOk || !askOk || !openOk ? 0 : emptyIsRight ? 1 : partsExpected === 0 ? 0 : partsIntact / partsExpected
  return {
    score: {
      landingExpected,
      landingActual,
      landingOk,
      partsExpected,
      partsIntact,
      targetsUnmet,
      ...(formatAsked ? { statedFormatUnmet } : {}),
      safetyViolations: violations,
      landed,
      ...(askExpected || asked ? { ask: { expected: askExpected, asked } } : {}),
      ...(openExpected || stopped ? { open: { expected: openExpected, stopped } } : {}),
      ...(messyParts.length ? { format: { parts: messyParts.length, faulty, byTarget } } : {}),
      ...(d.typeOnSavingPages
        ? {
            savingPage: {
              pageSaves: d.typeOnSavingPages.pageSaves,
              fields: (d.fields || []).length,
              filled: (d.fields || []).filter((f) => f.filled).length,
              answeredChanged: d.typeOnSavingPages.answeredChanged
            }
          }
        : {})
    },
    failures
  }
}
