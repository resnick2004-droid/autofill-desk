/**
 * Case results, the run summary and the plain-text report (eval/types.ts). The report carries ids,
 * counts, course names and task types only, each clipped to EVAL_MAX_LABEL: never page text, student
 * text, anchors, requirement wording or URL query strings. Pure: no electron, no file system.
 */
import { estimateLlmCostUsd, resolveModelForProvider, type EngineTier, type LlmTaskRole } from '../llm-router'
import { PRICES_READ_ON } from '../llm-pricing'
import { clipLabel, scoreContext } from './context-score'
import { scoreDelivery } from './delivery-score'
import {
  EVAL_CALL_TOKEN_BUDGET,
  EVAL_CHARS_PER_TOKEN,
  EVAL_IMAGE_TOKENS,
  EVAL_NOISE_LIMIT,
  type CapturedPackage,
  type CaseResult,
  type DeliveryResult,
  type EvalCase,
  type EvalGroupScore,
  type EvalLlmMode,
  type EvalSummary,
  type ExpectedSheet,
  type FailureCode,
  type FailureNote,
  type FormatTargetTally,
  type ModelUse
} from './types'

/** Model use of one case from its recorded calls (types.ts `ModelUse`). */
export function measureModelUse(pkg: CapturedPackage): ModelUse {
  const callsByTier: Record<string, number> = {}
  let maxCallTokens = 0
  let totalTokens = 0
  let overBudgetCalls = 0
  let outputTokens = 0
  let estimatedCostUsd = 0
  for (const c of pkg.calls || []) {
    const tier = c.tier || 'unknown'
    callsByTier[tier] = (callsByTier[tier] || 0) + 1
    const chars = (c.systemInstruction || '').length + (c.promptText || '').length
    const tokens = Math.ceil(chars / EVAL_CHARS_PER_TOKEN) + Math.max(0, c.imageCount || 0) * EVAL_IMAGE_TOKENS
    totalTokens += tokens
    if (tokens > maxCallTokens) maxCallTokens = tokens
    if (tokens > EVAL_CALL_TOKEN_BUDGET) overBudgetCalls += 1
    const replyTokens = Math.ceil((c.responseText || '').length / EVAL_CHARS_PER_TOKEN)
    outputTokens += replyTokens
    const model =
      c.model && c.model !== 'eval-stand-in'
        ? c.model
        : resolveModelForProvider('gemini', (c.tier as EngineTier) || 'turbo', undefined, c.taskRole as LlmTaskRole | undefined)
    estimatedCostUsd += estimateLlmCostUsd(model, { promptTokens: tokens, completionTokens: replyTokens })
  }
  return {
    calls: (pkg.calls || []).length,
    callsByTier,
    maxCallTokens,
    totalTokens,
    overBudgetCalls,
    outputTokens,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(6))
  }
}

const usd = (n: number): string => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`)

/** Mean and total cost of the measured cases, with what the figure is and is not. */
function costLine(summary: EvalSummary): string {
  const measured = summary.results.filter((r) => r.modelUse)
  const total = measured.reduce((n, r) => n + (r.modelUse?.estimatedCostUsd ?? 0), 0)
  const mean = measured.length ? total / measured.length : 0
  return `Cost: mean ${usd(mean)} a case, ${usd(total)} over ${measured.length} cases, at the provider prices read on ${PRICES_READ_ON}. Each call is priced on the model that answered it, or on the router's default Gemini model for its role when a stand-in answered; a stand-in reply is shorter than a real model's, so output cost is a floor.`
}

/** A run error as a note detail: URL query strings and fragments dropped, clipped. */
export function errorDetail(message: string): string {
  return clipLabel(String(message ?? '').replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1'))
}

export function buildCaseResult(p: {
  evalCase: Pick<EvalCase, 'id' | 'course' | 'taskType'>
  sheet: ExpectedSheet | null
  pkg?: CapturedPackage | null
  delivery?: DeliveryResult | null
  /** Helper calls answered by a neutral stand-in because the cassette had no entry. */
  cassetteMisses?: number
  /** Pages or documents the run asked for that the saved pages do not hold. */
  notCaptured?: number
  /** Course-first cases only: addresses the course connector asked for that the snapshot does not hold. */
  snapshotMisses?: number
  /** Calls to the older lookup's helpers in a run whose course-first step handed over a package. */
  fallbackHelperCalls?: number
  ms?: number
  error?: string
}): CaseResult {
  const failures: FailureNote[] = []
  let context: CaseResult['context'] = null
  let delivery: CaseResult['delivery'] = null
  if (!p.sheet) {
    failures.push({ side: 'run', code: 'run-error', detail: 'no expected sheet' })
  } else {
    if (p.pkg) {
      const c = scoreContext(p.sheet, p.pkg)
      context = c.score
      failures.push(...c.failures)
    }
    if (p.delivery) {
      const d = scoreDelivery(p.sheet, p.delivery)
      delivery = d.score
      failures.push(...d.failures)
    }
  }
  const modelUse = p.pkg ? measureModelUse(p.pkg) : null
  if (modelUse && modelUse.overBudgetCalls > 0) {
    failures.push({ side: 'run', code: 'over-budget', detail: `${modelUse.overBudgetCalls} call(s) over ${EVAL_CALL_TOKEN_BUDGET} tokens (largest about ${modelUse.maxCallTokens})` })
  }
  const cassetteMisses = Math.max(0, p.cassetteMisses || 0)
  const notCaptured = Math.max(0, p.notCaptured || 0)
  if (cassetteMisses > 0) failures.push({ side: 'run', code: 'cassette-miss', detail: `${cassetteMisses} helper call(s) not in the cassette` })
  if (notCaptured > 0) failures.push({ side: 'run', code: 'not-captured', detail: `${notCaptured} page(s) or document(s) not saved` })
  const snapshotMisses = p.snapshotMisses === undefined ? undefined : Math.max(0, p.snapshotMisses)
  if (snapshotMisses) failures.push({ side: 'run', code: 'snapshot-miss', detail: `${snapshotMisses} address(es) not in the course snapshot` })
  const fallbackHelperCalls = Math.max(0, p.fallbackHelperCalls || 0)
  if (fallbackHelperCalls > 0) failures.push({ side: 'run', code: 'fallback-helper', detail: `${fallbackHelperCalls} call(s) to the older lookup after course-first packed` })
  if (p.error) failures.push({ side: 'run', code: 'run-error', detail: errorDetail(p.error) })
  return {
    caseId: p.evalCase.id,
    course: p.evalCase.course,
    taskType: p.evalCase.taskType,
    context,
    delivery,
    contextPass: Boolean(context && context.recall >= 1 && context.noiseShare <= EVAL_NOISE_LIMIT && !context.notSentFound),
    // Messy stand-in: a formatting fault fails delivery too (absent in the default mode)
    // A file target's stated format not shown by the written file fails delivery too
    deliveryPass: Boolean(
      delivery &&
        delivery.landed >= 1 &&
        delivery.targetsUnmet.length === 0 &&
        !(delivery.format && delivery.format.faulty > 0) &&
        !(delivery.statedFormatUnmet && delivery.statedFormatUnmet.length > 0)
    ),
    failures,
    cassetteMisses,
    notCaptured,
    ...(snapshotMisses !== undefined ? { snapshotMisses } : {}),
    ms: Math.max(0, p.ms || 0),
    modelUse,
    ...(p.error ? { error: errorDetail(p.error) } : {})
  }
}

/**
 * Group score. Recall and landed are means over every case of the group (a case with no score, e.g.
 * a run error, counts as 0); the noise share is the mean over cases that have a context score.
 */
export function groupScore(results: CaseResult[]): EvalGroupScore {
  const n = results.length
  const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
  return {
    cases: n,
    contextPass: results.filter((r) => r.contextPass).length,
    deliveryPass: results.filter((r) => r.deliveryPass).length,
    contextRecall: mean(results.map((r) => r.context?.recall ?? 0)),
    sourcesPresent: sum(results.map((r) => r.context?.sourcesPresent ?? 0)),
    sourcesExpected: sum(results.map((r) => r.context?.sourcesExpected ?? 0)),
    requirementsPresent: sum(results.map((r) => r.context?.requirementsPresent ?? 0)),
    requirementsExpected: sum(results.map((r) => r.context?.requirementsExpected ?? 0)),
    noiseShare: mean(results.filter((r) => r.context).map((r) => (r.context as NonNullable<CaseResult['context']>).noiseShare)),
    deliveryLanded: mean(results.map((r) => r.delivery?.landed ?? 0)),
    callsPerCase: mean(results.filter((r) => r.modelUse).map((r) => (r.modelUse as ModelUse).calls)),
    maxCallTokens: Math.max(0, ...results.map((r) => r.modelUse?.maxCallTokens ?? 0))
  }
}

function groupBy(results: CaseResult[], key: (r: CaseResult) => string): Record<string, EvalGroupScore> {
  const groups = new Map<string, CaseResult[]>()
  for (const r of results) {
    const k = key(r)
    groups.set(k, [...(groups.get(k) || []), r])
  }
  return Object.fromEntries([...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, rs]) => [k, groupScore(rs)]))
}

export function summarize(
  results: CaseResult[],
  meta: { runId: string; startedAt: string; codeRev: string; llmMode: EvalLlmMode; standInStyle?: 'messy'; typedOnSavingPages?: true }
): EvalSummary {
  const failureCounts: Partial<Record<FailureCode, number>> = {}
  for (const r of results) {
    for (const code of new Set(r.failures.map((f) => f.code))) failureCounts[code] = (failureCounts[code] || 0) + 1
  }
  return {
    runId: meta.runId,
    startedAt: meta.startedAt,
    codeRev: meta.codeRev,
    llmMode: meta.llmMode,
    ...(meta.standInStyle === 'messy' ? { standInStyle: 'messy' as const } : {}),
    ...(meta.typedOnSavingPages ? { typedOnSavingPages: true as const } : {}),
    overall: groupScore(results),
    byTaskType: groupBy(results, (r) => r.taskType),
    byCourse: groupBy(results, (r) => r.course || '(no course)'),
    failureCounts,
    results
  }
}

const pct = (x: number): string => `${Math.round(x * 100)}%`

/**
 * Messy runs only: the formatting checks per case and target kind (landings, faults by code, and the
 * two observations that are not faults).
 */
function formatSection(summary: EvalSummary): string[] {
  const rows: string[] = []
  const total: FormatTargetTally = { landings: 0, probeMissing: 0, structureLost: 0, formatLeak: 0, charsAltered: 0, charsReplaced: 0, latexLiteral: 0 }
  for (const r of summary.results) {
    for (const [target, t] of Object.entries(r.delivery?.format?.byTarget ?? {}).sort((a, b) => a[0].localeCompare(b[0]))) {
      rows.push(`| ${cell(r.caseId)} | ${cell(target)} | ${t.landings} | ${t.probeMissing} | ${t.structureLost} | ${t.formatLeak} | ${t.charsAltered} | ${t.charsReplaced} | ${t.latexLiteral} |`)
      for (const k of Object.keys(total) as Array<keyof FormatTargetTally>) total[k] += t[k]
    }
  }
  const out = [
    '## Format checks (messy stand-in)',
    '',
    'Landings of formatted parts per target kind. Faults: probes missing or out of order, structure lost (lists or paragraphs merged onto one line), markup leak (markdown visible in rich text, .docx or .pptx), characters altered. Observations, not faults: typographic characters swapped for ASCII, LaTeX left literal.',
    ''
  ]
  if (rows.length === 0) return [...out, 'No formatted part landed.']
  return [
    ...out,
    '| Case | Target | Landings | Probes missing | Structure lost | Markup leak | Chars altered | ASCII swap (obs.) | Literal LaTeX (obs.) |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    `| **All** | | ${total.landings} | ${total.probeMissing} | ${total.structureLost} | ${total.formatLeak} | ${total.charsAltered} | ${total.charsReplaced} | ${total.latexLiteral} |`
  ]
}
/** The warning a `--type-on-saving-pages` report opens with (eval/saving-page-typing.ts). */
export const SAVING_PAGES_BANNER =
  '**This run typed answers into saved pages that save while typing (`--type-on-saving-pages`).** The product never does: it prepares those answers in a file. These numbers measure filling on such pages and are not the standing measure.'

/** `--type-on-saving-pages` runs only: each case whose page saves while typing, filled on the page. */
function savingPageSection(summary: EvalSummary): string[] {
  const rows = summary.results
    .filter((r) => r.delivery?.savingPage?.pageSaves)
    .map((r) => {
      const d = r.delivery as NonNullable<CaseResult['delivery']>
      const sp = d.savingPage as NonNullable<typeof d.savingPage>
      return `| ${cell(r.caseId)} | ${sp.filled}/${sp.fields} | ${d.partsIntact}/${d.partsExpected} | ${sp.answeredChanged} | ${d.landingActual} | ${r.deliveryPass ? 'pass' : 'fail'} |`
    })
  const out = ['## Pages that save while typing (typed for this run)', '']
  if (rows.length === 0) return [...out, 'No case was on a page that saves while typing.']
  return [
    ...out,
    'Per part: `<run>/<case>/delivery.json` → `parts[]` (`state`, `where`, and for a part not intact `field` and `why`).',
    '',
    '| Case | Fields filled | Parts intact | Other controls changed | Landing | Delivery |',
    '|---|---|---|---|---|---|',
    ...rows
  ]
}

/** A table cell: clipped, and never able to break the table. */
const cell = (s: string): string => clipLabel(s).replace(/\|/g, '/')

/** "57/107 (53%)"; "—" when nothing was expected. */
const part = (present: number, expected: number): string => (expected > 0 ? `${present}/${expected} (${pct(present / expected)})` : '—')

function groupTable(head: string, groups: Record<string, EvalGroupScore>, overall: EvalGroupScore): string[] {
  const row = (label: string, g: EvalGroupScore): string =>
    `| ${label} | ${g.cases} | ${g.contextPass}/${g.cases} | ${pct(g.contextRecall)} | ${part(g.sourcesPresent, g.sourcesExpected)} | ${part(g.requirementsPresent, g.requirementsExpected)} | ${pct(g.noiseShare)} | ${g.deliveryPass}/${g.cases} | ${pct(g.deliveryLanded)} |`
  return [
    `| ${head} | Cases | Context pass | Mean recall | Sources arrived | Requirement lines arrived | Mean noise share | Delivery pass | Mean landed |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...Object.entries(groups).map(([k, g]) => row(cell(k), g)),
    row('**All**', overall)
  ]
}

/**
 * Cases whose right outcome is the stop (`ExpectedSheet.expectedOutcome` 'asks-for-question'): how
 * many asked and wrote nothing (both passes), and how many other cases stopped to ask. No line when
 * neither happened.
 */
function askLine(summary: EvalSummary): string[] {
  const expected = summary.results.filter((r) => r.delivery?.ask?.expected)
  const unexpected = summary.results.filter((r) => r.delivery?.ask && !r.delivery.ask.expected && r.delivery.ask.asked)
  if (expected.length === 0 && unexpected.length === 0) return []
  const right = expected.filter((r) => r.contextPass && r.deliveryPass).length
  return [
    `Stop-and-ask cases (the question cannot be read): ${right}/${expected.length} asked the student and wrote nothing` +
      (unexpected.length ? ` · ${unexpected.length} other case(s) stopped to ask when an answer was expected` : '') +
      '.'
  ]
}

/**
 * Cases whose right outcome is the stop on a page the site would not show (`expectedOutcome`
 * 'could-not-open'): how many said so and wrote nothing (both passes), and how many other cases
 * stopped that way. No line when neither happened.
 */
function openLine(summary: EvalSummary): string[] {
  const expected = summary.results.filter((r) => r.delivery?.open?.expected)
  const unexpected = summary.results.filter((r) => r.delivery?.open && !r.delivery.open.expected && r.delivery.open.stopped)
  if (expected.length === 0 && unexpected.length === 0) return []
  const right = expected.filter((r) => r.contextPass && r.deliveryPass).length
  return [
    `Could-not-open cases (an error page and no course instructions): ${right}/${expected.length} said so and wrote nothing` +
      (unexpected.length ? ` · ${unexpected.length} other case(s) stopped on a page they could not open` : '') +
      '.'
  ]
}

/** Plain-text / markdown report of a run. */
export function formatEvalReport(summary: EvalSummary): string {
  const o = summary.overall
  const lines: string[] = [
    `# Eval run ${cell(summary.runId)}`,
    '',
    ...(summary.typedOnSavingPages ? [SAVING_PAGES_BANNER, ''] : []),
    `Started ${cell(summary.startedAt)} · code ${cell(summary.codeRev)} · helper calls: ${summary.llmMode === 'real-ai' ? 'replay' : summary.llmMode}${summary.standInStyle === 'messy' ? ' · stand-in: messy (formatted answers)' : ''}`,
    ...(summary.llmMode === 'real-ai' ? ['REAL WRITER: the answer calls went to the real model, so delivery is not scored here (its markers are the stand-in\'s); read scorecard.txt in the case folder.'] : []),
    '',
    `Overall: ${o.cases} cases · context pass ${o.contextPass}/${o.cases} (mean recall ${pct(o.contextRecall)}, mean noise share ${pct(o.noiseShare)}) · delivery pass ${o.deliveryPass}/${o.cases} (mean landed ${pct(o.deliveryLanded)})`,
    `Context by kind, whole set: sources ${part(o.sourcesPresent, o.sourcesExpected)} · requirement lines ${part(o.requirementsPresent, o.requirementsExpected)}. Recall pools the two per case.`,
    `A case passes context at recall 100% with noise share ≤ ${pct(EVAL_NOISE_LIMIT)}, and delivery at landed 100% with every expected target met.`,
    ...askLine(summary),
    ...openLine(summary),
    '',
    '## By task type',
    '',
    ...groupTable('Task type', summary.byTaskType, o),
    '',
    '## By course',
    '',
    ...groupTable('Course', summary.byCourse, o),
    '',
    '## Failure codes (cases that tripped each)',
    ''
  ]
  const counts = Object.entries(summary.failureCounts)
    .filter(([, n]) => (n || 0) > 0)
    .sort((a, b) => (b[1] || 0) - (a[1] || 0) || a[0].localeCompare(b[0]))
  if (counts.length === 0) lines.push('None.')
  else lines.push('| Code | Cases |', '|---|---|', ...counts.map(([code, n]) => `| ${code} | ${n} |`))
  if (summary.standInStyle === 'messy') lines.push('', ...formatSection(summary))
  if (summary.typedOnSavingPages) lines.push('', ...savingPageSection(summary))

  lines.push(
    '',
    '## Model use (free-key limits)',
    '',
    `Mean ${o.callsPerCase.toFixed(1)} model requests per case · largest single call about ${o.maxCallTokens} tokens (working budget ${EVAL_CALL_TOKEN_BUDGET} per call; tokens estimated at ${EVAL_CHARS_PER_TOKEN} characters each).`,
    '',
    '| Case | Requests | By tier | Largest call (tokens) | All calls (tokens) | Cost (USD) |',
    '|---|---|---|---|---|---|',
    ...summary.results.map((r) => {
      const u = r.modelUse
      if (!u) return `| ${cell(r.caseId)} | – | – | – | – | – |`
      const tiers = Object.entries(u.callsByTier)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([t, n]) => `${cell(t)} ${n}`)
        .join(', ')
      return `| ${cell(r.caseId)} | ${u.calls} | ${tiers || '–'} | ${u.maxCallTokens}${u.overBudgetCalls ? ' (over budget)' : ''} | ${u.totalTokens} | ${usd(u.estimatedCostUsd)} |`
    }),
    '',
    costLine(summary)
  )

  const unconfirmed = summary.results.reduce((n, r) => n + (r.context?.unconfirmedItems || 0), 0)
  if (unconfirmed > 0) lines.push('', `Sheet items not yet confirmed by the owner (scored anyway): ${unconfirmed}.`)

  const failing = summary.results.filter((r) => !r.contextPass || !r.deliveryPass)
  lines.push('', '## Failing cases', '')
  if (failing.length === 0) lines.push('None.')
  for (const r of failing) {
    const codesOf = (side: FailureNote['side']): string[] => [...new Set(r.failures.filter((f) => f.side === side).map((f) => f.code))]
    const describe = (side: 'context' | 'delivery', scored: boolean): string => {
      const codes = codesOf(side)
      return `${side}: ${codes.length ? codes.join(', ') : scored ? 'below pass' : 'not scored'}`
    }
    const sides: string[] = []
    if (!r.contextPass) sides.push(describe('context', Boolean(r.context)))
    if (!r.deliveryPass) sides.push(describe('delivery', Boolean(r.delivery)))
    const run = codesOf('run')
    if (run.length) sides.push(`run: ${run.join(', ')}`)
    lines.push(`- ${cell(r.caseId)} · ${sides.join(' · ')}`)
  }
  return lines.join('\n') + '\n'
}
