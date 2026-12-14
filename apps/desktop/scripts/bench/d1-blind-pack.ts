/**
 * D-1 Blind Quality & Unit-Economics Benchmark Pack (docs/quality/process.md).
 *
 * Pure offline harness ($0):
 *  1. Scrubs model/tool identity leaks from candidate assignment outputs.
 *  2. Cryptographically shuffles variants per case into blind labels (A, B, C...).
 *  3. Emits a human-gradable `blind-packet.md`, `blind-scores.template.json`, and `sealed-key.json`.
 *  4. Unseals completed grades to compute rubric win-rate, student time savings,
 *     per-assignment USD cost, monthly gross-margin projections, and a GO / FIX verdict.
 *
 * CLI:
 *   npx tsx apps/desktop/scripts/bench/d1-blind-pack.ts demo
 *   npx tsx apps/desktop/scripts/bench/d1-blind-pack.ts pack <input.json> <outDir>
 *   npx tsx apps/desktop/scripts/bench/d1-blind-pack.ts grade <sealed-key.json> <scores.json>
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type VariantRole = 'manual-baseline' | 'app-free' | 'app-frontier' | (string & {})

export interface BlindCandidateInput {
  variantId: VariantRole
  modelLabel?: string
  content: string
  /** Total estimated API cost in USD for this assignment (0 for manual baseline / free key). */
  costUsd: number
  /** Active wall-clock student time in minutes (excluding autonomous background work). */
  studentMinutes?: number
  /** Number of LLM calls made for this case. */
  llmCalls?: number
  /** Fraction (0..1) of prompt tokens served from provider prompt cache. */
  cacheHitRatio?: number
}

export interface BlindCaseInput {
  caseId: string
  title: string
  course: string
  taskType: 'essay' | 'discussion' | 'presentation' | 'quiz' | 'problem-set' | 'lab' | 'other'
  rubricSummary: string
  candidates: BlindCandidateInput[]
}

export interface SealedMappingEntry {
  caseId: string
  title: string
  course: string
  taskType: BlindCaseInput['taskType']
  labelToVariant: Record<string, VariantRole>
  telemetryByVariant: Record<
    string,
    {
      modelLabel: string
      costUsd: number
      studentMinutes: number | null
      llmCalls: number
      cacheHitRatio: number
    }
  >
}

export interface SealedKeyFile {
  version: 1
  createdAt: string
  cases: SealedMappingEntry[]
}

export interface BlindCandidateGrade {
  label: string
  /** Overall rubric quality score (1 = failing, 5 = A+ ready to submit). */
  rubricScore: number
  /** Course-specific grounding accuracy (1 = generic/hallucinated, 5 = cites course readings accurately). */
  groundingScore: number
  /** Formatting & instruction compliance (1 = misses requirements, 5 = exact match). */
  formatScore: number
  /** Total student minutes spent (prompting/pasting + reviewing/editing). */
  studentMinutes: number
  notes?: string
}

export interface BlindCaseScore {
  caseId: string
  winnerLabel: string
  grades: BlindCandidateGrade[]
}

export interface BlindScoresFile {
  version: 1
  grader?: string
  cases: BlindCaseScore[]
}

export interface D1GateThresholds {
  /** Minimum share of cases where frontier beats or ties manual baseline on rubricScore. */
  minWinOrTieRate: number
  /** Minimum mean rubric score (out of 5) for frontier variant. */
  minMeanRubricScore: number
  /** Frontier student minutes must be <= this fraction of manual baseline minutes. */
  maxStudentTimeRatio: number
  /** Max acceptable average API cost per assignment (USD) at target scale. */
  maxCostPerAssignmentUsd: number
  /** Assumed assignments per active student per month for margin modeling. */
  assignmentsPerMonth: number
  /** Target monthly subscription price (USD) for gross-margin check. */
  targetMonthlyPriceUsd: number
  /** Minimum acceptable gross margin (0..1) after API cost. */
  minGrossMargin: number
}

export const DEFAULT_D1_THRESHOLDS: D1GateThresholds = {
  minWinOrTieRate: 0.7,
  minMeanRubricScore: 4.0,
  maxStudentTimeRatio: 0.5,
  maxCostPerAssignmentUsd: 0.12,
  assignmentsPerMonth: 40,
  targetMonthlyPriceUsd: 14.99,
  minGrossMargin: 0.65
}

const IDENTITY_LEAK_PATTERNS: Array<[RegExp, string]> = [
  [/^\s*(?:generated|drafted|created|produced|written)\s+by\s+[^\n]+$/gim, ''],
  [/^\s*(?:model|provider|engine|run\s*id|variant)\s*:\s*[^\n]+$/gim, ''],
  [/\b(?:AutoFill\s+Desk|HUD\s+Copilot)\b/gi, '[REDACTED_TOOL]'],
  [/\b(?:Claude(?:\s+(?:3(?:\.[57])?|4)(?:\s+(?:Sonnet|Opus|Haiku))?)?|Anthropic)\b/gi, '[REDACTED_MODEL]'],
  [/\b(?:ChatGPT|OpenAI|GPT-4o(?:-mini)?|GPT-4\.1(?:-mini)?|GPT-5(?:-mini)?)\b/gi, '[REDACTED_MODEL]'],
  [/\b(?:Gemini(?:\s+\d+(?:\.\d+)?\s*(?:Pro|Flash(?:-Lite)?))?)\b/gi, '[REDACTED_MODEL]']
]

/** Strips tool/model provenance lines and identifiers so blind grading stays uncontaminated. */
export function scrubCandidateText(raw: string): string {
  let out = String(raw || '').replace(/\r\n/g, '\n')
  for (const [pattern, replacement] of IDENTITY_LEAK_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

/** Unbiased Fisher-Yates shuffle backed by `crypto.randomInt`. */
export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function labelForIndex(idx: number): string {
  return String.fromCharCode(65 + idx) // A, B, C, ...
}

export interface BuiltBlindPack {
  packetMarkdown: string
  scoresTemplate: BlindScoresFile
  sealedKey: SealedKeyFile
}

export function buildBlindPacket(cases: readonly BlindCaseInput[]): BuiltBlindPack {
  const sealedCases: SealedMappingEntry[] = []
  const templateCases: BlindCaseScore[] = []
  const mdLines: string[] = [
    '# D-1 Blind Quality Evaluation Packet',
    '',
    'Grade each submission blindly on a 1–5 scale for **Rubric Quality**, **Course Grounding**, and **Format Compliance**, plus estimated total **Student Minutes** (including review/cleanup).',
    'Candidate letters (`A`, `B`, `C`) are independently randomized per case.',
    ''
  ]

  for (const c of cases) {
    if (c.candidates.length < 2) {
      throw new Error(`Case "${c.caseId}" must contain at least 2 candidates.`)
    }
    const shuffled = cryptoShuffle(c.candidates)
    const labelToVariant: Record<string, VariantRole> = {}
    const telemetryByVariant: SealedMappingEntry['telemetryByVariant'] = {}
    const templateGrades: BlindCandidateGrade[] = []

    mdLines.push(`## Case: ${c.caseId} — ${c.title}`)
    mdLines.push(`- **Course:** ${c.course}`)
    mdLines.push(`- **Type:** ${c.taskType}`)
    mdLines.push(`- **Rubric:** ${c.rubricSummary}`)
    mdLines.push('')

    for (let i = 0; i < shuffled.length; i++) {
      const cand = shuffled[i]
      const label = labelForIndex(i)
      labelToVariant[label] = cand.variantId
      telemetryByVariant[cand.variantId] = {
        modelLabel: cand.modelLabel || cand.variantId,
        costUsd: Math.max(0, Number(cand.costUsd || 0)),
        studentMinutes: typeof cand.studentMinutes === 'number' ? cand.studentMinutes : null,
        llmCalls: Math.max(0, Number(cand.llmCalls || 0)),
        cacheHitRatio: Math.min(1, Math.max(0, Number(cand.cacheHitRatio || 0)))
      }
      templateGrades.push({
        label,
        rubricScore: 0,
        groundingScore: 0,
        formatScore: 0,
        studentMinutes: typeof cand.studentMinutes === 'number' ? cand.studentMinutes : 0,
        notes: ''
      })

      mdLines.push(`### Submission ${label}`)
      mdLines.push('')
      mdLines.push(scrubCandidateText(cand.content))
      mdLines.push('')
    }

    mdLines.push('---')
    mdLines.push('')
    sealedCases.push({
      caseId: c.caseId,
      title: c.title,
      course: c.course,
      taskType: c.taskType,
      labelToVariant,
      telemetryByVariant
    })
    templateCases.push({
      caseId: c.caseId,
      winnerLabel: '',
      grades: templateGrades
    })
  }

  return {
    packetMarkdown: mdLines.join('\n'),
    scoresTemplate: { version: 1, grader: '', cases: templateCases },
    sealedKey: { version: 1, createdAt: new Date().toISOString(), cases: sealedCases }
  }
}

export interface VariantAggregate {
  variantId: string
  casesGraded: number
  meanRubricScore: number
  meanGroundingScore: number
  meanFormatScore: number
  meanStudentMinutes: number
  firstPlaceWins: number
  meanCostUsd: number
  projectedMonthlyCostUsd: number
  projectedGrossMargin: number
}

export interface D1BenchmarkReport {
  verdict: 'GO' | 'FIX'
  reasons: string[]
  frontierVariantId: string
  baselineVariantId: string
  casesEvaluated: number
  frontierWinRateVsBaseline: number
  frontierWinOrTieRateVsBaseline: number
  studentTimeRatioVsBaseline: number
  variants: VariantAggregate[]
}

export function aggregateBlindResults(
  sealedKey: SealedKeyFile,
  scores: BlindScoresFile,
  thresholds: D1GateThresholds = DEFAULT_D1_THRESHOLDS,
  opts: { frontierVariantId?: string; baselineVariantId?: string } = {}
): D1BenchmarkReport {
  const frontierId = opts.frontierVariantId ?? 'app-frontier'
  const baselineId = opts.baselineVariantId ?? 'manual-baseline'
  const keyByCase = new Map(sealedKey.cases.map((c) => [c.caseId, c]))

  const accum = new Map<
    string,
    {
      n: number
      rubric: number
      grounding: number
      format: number
      minutes: number
      wins: number
      costUsd: number
    }
  >()

  let casesEvaluated = 0
  let frontierWinsVsBase = 0
  let frontierTiesVsBase = 0
  let headToHeadCases = 0

  for (const scored of scores.cases) {
    const sealed = keyByCase.get(scored.caseId)
    if (!sealed) continue
    casesEvaluated += 1

    const winnerVariant = sealed.labelToVariant[scored.winnerLabel]
    const rubricByVariant = new Map<string, number>()

    for (const g of scored.grades) {
      const variantId = sealed.labelToVariant[g.label]
      if (!variantId) continue
      const tele = sealed.telemetryByVariant[variantId]
      const cur = accum.get(variantId) ?? {
        n: 0,
        rubric: 0,
        grounding: 0,
        format: 0,
        minutes: 0,
        wins: 0,
        costUsd: 0
      }
      cur.n += 1
      cur.rubric += g.rubricScore
      cur.grounding += g.groundingScore
      cur.format += g.formatScore
      cur.minutes += g.studentMinutes
      if (winnerVariant === variantId) cur.wins += 1
      cur.costUsd += tele?.costUsd ?? 0
      accum.set(variantId, cur)
      rubricByVariant.set(variantId, g.rubricScore)
    }

    const fScore = rubricByVariant.get(frontierId)
    const bScore = rubricByVariant.get(baselineId)
    if (fScore !== undefined && bScore !== undefined) {
      headToHeadCases += 1
      if (fScore > bScore) frontierWinsVsBase += 1
      else if (fScore === bScore) frontierTiesVsBase += 1
    }
  }

  const round2 = (n: number) => Math.round(n * 100) / 100
  const round4 = (n: number) => Math.round(n * 10_000) / 10_000

  const variants: VariantAggregate[] = [...accum.entries()]
    .map(([variantId, a]) => {
      const meanCostUsd = a.n > 0 ? a.costUsd / a.n : 0
      const monthlyCost = meanCostUsd * thresholds.assignmentsPerMonth
      const margin =
        thresholds.targetMonthlyPriceUsd > 0
          ? (thresholds.targetMonthlyPriceUsd - monthlyCost) / thresholds.targetMonthlyPriceUsd
          : 0
      return {
        variantId,
        casesGraded: a.n,
        meanRubricScore: round2(a.n ? a.rubric / a.n : 0),
        meanGroundingScore: round2(a.n ? a.grounding / a.n : 0),
        meanFormatScore: round2(a.n ? a.format / a.n : 0),
        meanStudentMinutes: round2(a.n ? a.minutes / a.n : 0),
        firstPlaceWins: a.wins,
        meanCostUsd: round4(meanCostUsd),
        projectedMonthlyCostUsd: round2(monthlyCost),
        projectedGrossMargin: round4(margin)
      }
    })
    .sort((a, b) => b.meanRubricScore - a.meanRubricScore)

  const frontier = variants.find((v) => v.variantId === frontierId)
  const baseline = variants.find((v) => v.variantId === baselineId)

  const winRate = headToHeadCases > 0 ? round4(frontierWinsVsBase / headToHeadCases) : 0
  const winOrTieRate = headToHeadCases > 0 ? round4((frontierWinsVsBase + frontierTiesVsBase) / headToHeadCases) : 0
  const timeRatio =
    frontier && baseline && baseline.meanStudentMinutes > 0
      ? round4(frontier.meanStudentMinutes / baseline.meanStudentMinutes)
      : 1

  const reasons: string[] = []
  if (!frontier) {
    reasons.push(`Missing frontier variant "${frontierId}" in graded results.`)
  } else {
    if (winOrTieRate < thresholds.minWinOrTieRate) {
      reasons.push(
        `Frontier win-or-tie rate (${(winOrTieRate * 100).toFixed(1)}%) is below ${(thresholds.minWinOrTieRate * 100).toFixed(0)}% bar.`
      )
    }
    if (frontier.meanRubricScore < thresholds.minMeanRubricScore) {
      reasons.push(
        `Frontier mean rubric score (${frontier.meanRubricScore}) is below ${thresholds.minMeanRubricScore}.`
      )
    }
    if (baseline && timeRatio > thresholds.maxStudentTimeRatio) {
      reasons.push(
        `Frontier student time (${frontier.meanStudentMinutes} min) is ${(timeRatio * 100).toFixed(0)}% of manual baseline (${baseline.meanStudentMinutes} min); target <= ${(thresholds.maxStudentTimeRatio * 100).toFixed(0)}%.`
      )
    }
    if (frontier.meanCostUsd > thresholds.maxCostPerAssignmentUsd) {
      reasons.push(
        `Mean cost per assignment ($${frontier.meanCostUsd.toFixed(4)}) exceeds $${thresholds.maxCostPerAssignmentUsd.toFixed(2)} cap.`
      )
    }
    if (frontier.projectedGrossMargin < thresholds.minGrossMargin) {
      reasons.push(
        `Projected gross margin (${(frontier.projectedGrossMargin * 100).toFixed(1)}%) at $${thresholds.targetMonthlyPriceUsd}/mo is below ${(thresholds.minGrossMargin * 100).toFixed(0)}%.`
      )
    }
  }

  return {
    verdict: reasons.length === 0 ? 'GO' : 'FIX',
    reasons,
    frontierVariantId: frontierId,
    baselineVariantId: baselineId,
    casesEvaluated,
    frontierWinRateVsBaseline: winRate,
    frontierWinOrTieRateVsBaseline: winOrTieRate,
    studentTimeRatioVsBaseline: timeRatio,
    variants
  }
}

export function formatReportMarkdown(report: D1BenchmarkReport): string {
  const lines: string[] = [
    `# D-1 Blind Benchmark Result — **${report.verdict}**`,
    '',
    `- **Cases evaluated:** ${report.casesEvaluated}`,
    `- **Frontier win / win-or-tie vs. manual baseline:** ${(report.frontierWinRateVsBaseline * 100).toFixed(1)}% / ${(report.frontierWinOrTieRateVsBaseline * 100).toFixed(1)}%`,
    `- **Student time ratio (frontier / baseline):** ${(report.studentTimeRatioVsBaseline * 100).toFixed(1)}%`,
    ''
  ]
  if (report.reasons.length > 0) {
    lines.push('### Blocking Reasons')
    for (const r of report.reasons) lines.push(`- ${r}`)
    lines.push('')
  }
  lines.push('| Variant | Cases | Rubric (/5) | Grounding (/5) | Format (/5) | Student Min | Wins | Avg Cost | Monthly (40x) | Margin |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const v of report.variants) {
    lines.push(
      `| ${v.variantId} | ${v.casesGraded} | ${v.meanRubricScore.toFixed(2)} | ${v.meanGroundingScore.toFixed(2)} | ${v.meanFormatScore.toFixed(2)} | ${v.meanStudentMinutes.toFixed(1)} | ${v.firstPlaceWins} | $${v.meanCostUsd.toFixed(4)} | $${v.projectedMonthlyCostUsd.toFixed(2)} | ${(v.projectedGrossMargin * 100).toFixed(1)}% |`
    )
  }
  return lines.join('\n')
}

export function writeBlindPackToDir(outDir: string, cases: readonly BlindCaseInput[]): BuiltBlindPack {
  fs.mkdirSync(outDir, { recursive: true })
  const built = buildBlindPacket(cases)
  fs.writeFileSync(path.join(outDir, 'blind-packet.md'), built.packetMarkdown, 'utf8')
  fs.writeFileSync(path.join(outDir, 'blind-scores.template.json'), JSON.stringify(built.scoresTemplate, null, 2), 'utf8')
  fs.writeFileSync(path.join(outDir, 'sealed-key.json'), JSON.stringify(built.sealedKey, null, 2), 'utf8')
  return built
}

export function runSyntheticDemo(): { report: D1BenchmarkReport; outDir: string } {
  const sampleCases: BlindCaseInput[] = Array.from({ length: 10 }, (_, idx) => ({
    caseId: `case-${String(idx + 1).padStart(2, '0')}`,
    title: `Assignment ${idx + 1}: Policy Analysis`,
    course: idx % 2 === 0 ? 'ECON 210' : 'HIST 205',
    taskType: idx % 3 === 0 ? 'essay' : idx % 3 === 1 ? 'discussion' : 'presentation',
    rubricSummary: 'Cite two assigned course readings, answer all prompt sub-questions, adhere to stated format.',
    candidates: [
      {
        variantId: 'manual-baseline',
        modelLabel: 'Manual Copy-Paste (ChatGPT)',
        content: `Generated by ChatGPT\nModel: GPT-4o\n\nManual essay draft for case ${idx + 1} with general background.`,
        costUsd: 0,
        studentMinutes: 28,
        llmCalls: 1
      },
      {
        variantId: 'app-free',
        modelLabel: 'Gemini Flash (Free)',
        content: `Generated by AutoFill Desk\nModel: Gemini 2.5 Flash\n\nCourse-grounded draft for case ${idx + 1} citing Week ${idx + 1} reading.`,
        costUsd: 0,
        studentMinutes: 6,
        llmCalls: 4,
        cacheHitRatio: 0.45
      },
      {
        variantId: 'app-frontier',
        modelLabel: 'Claude Sonnet 4 (Cached)',
        content: `Model: Claude 4 Sonnet\n\nDeep course-grounded synthesis for case ${idx + 1} referencing syllabus rubric and Week ${idx + 1} reading.`,
        costUsd: 0.042,
        studentMinutes: 4.5,
        llmCalls: 4,
        cacheHitRatio: 0.72
      }
    ]
  }))

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-blind-demo-'))
  const built = writeBlindPackToDir(outDir, sampleCases)

  // Simulate realistic blind grader scores (without seeing variant IDs)
  const simulatedScores: BlindScoresFile = {
    version: 1,
    grader: 'synthetic-demo',
    cases: built.sealedKey.cases.map((sc) => {
      const grades: BlindCandidateGrade[] = Object.entries(sc.labelToVariant).map(([label, variant]) => {
        if (variant === 'app-frontier') {
          return { label, rubricScore: 4.6, groundingScore: 4.8, formatScore: 4.7, studentMinutes: 4.5 }
        }
        if (variant === 'app-free') {
          return { label, rubricScore: 3.9, groundingScore: 4.3, formatScore: 4.2, studentMinutes: 6.0 }
        }
        return { label, rubricScore: 4.1, groundingScore: 3.1, formatScore: 3.8, studentMinutes: 28.0 }
      })
      const winner = [...grades].sort((a, b) => b.rubricScore - a.rubricScore)[0]
      return { caseId: sc.caseId, winnerLabel: winner.label, grades }
    })
  }

  const report = aggregateBlindResults(built.sealedKey, simulatedScores)
  fs.writeFileSync(path.join(outDir, 'd1-report.md'), formatReportMarkdown(report), 'utf8')
  return { report, outDir }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)
if (isCli) {
  const cmd = process.argv[2] || 'demo'
  if (cmd === 'demo') {
    const { report, outDir } = runSyntheticDemo()
    console.log(formatReportMarkdown(report))
    console.log(`\nDemo artifacts written to: ${outDir}`)
  } else if (cmd === 'pack' && process.argv[3] && process.argv[4]) {
    const input = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) as BlindCaseInput[]
    writeBlindPackToDir(process.argv[4], input)
    console.log(`Blind packet written to ${process.argv[4]} (${input.length} cases)`)
  } else if (cmd === 'grade' && process.argv[3] && process.argv[4]) {
    const key = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) as SealedKeyFile
    const scores = JSON.parse(fs.readFileSync(process.argv[4], 'utf8')) as BlindScoresFile
    const report = aggregateBlindResults(key, scores)
    console.log(formatReportMarkdown(report))
    process.exit(report.verdict === 'GO' ? 0 : 1)
  } else {
    console.error('Usage: d1-blind-pack.ts [demo | pack <input.json> <outDir> | grade <sealed-key.json> <scores.json>]')
    process.exit(2)
  }
}
