/**
 * Wave 4 unit tests — STEM mathjs/nerdamer verifier, ExcelJS live-formula .xlsx builder,
 * and flywheel-ready sanitized task telemetry ledger.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import ExcelJS from 'exceljs'
import {
  areExpressionsEquivalent,
  differentiateExpression,
  evaluateMathExpression,
  integrateExpression,
  latexToExpression,
  solveSymbolicEquation
} from '../../electron/services/autofill/portal/stem/math-verifier'
import { evaluateSafeCalcExpr } from '../../electron/services/autofill/calc-engine'
import {
  buildXlsxBuffer,
  extractQuantTablesFromBlueprint
} from '../../electron/services/autofill/portal/deliver/xlsx-builder'
import {
  readRecentTelemetry,
  summarizeTelemetryLedger,
  TaskTelemetryTracker
} from '../../electron/services/autofill/quality/task-telemetry'
import type { DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'

async function run(): Promise<void> {
  // 1. T10a — mathjs numeric, units, statistics, matrices + calc-engine fallback
  const unitRes = evaluateMathExpression('12 cm to inch', 2)
  assert.ok(unitRes && unitRes.formatted.startsWith('4.72') && unitRes.unit === 'inch', `got ${JSON.stringify(unitRes)}`)

  const statRes = evaluateSafeCalcExpr('mean([10, 20, 30, 40])')
  assert.equal(statRes, '25')

  const detRes = evaluateMathExpression('det([[1, 2], [3, 4]])')
  assert.equal(detRes?.formatted, '-2')
  console.log('✓ T10a: mathjs units, statistics, matrix evaluation & calc-engine fallback passed')

  // 2. T10b — nerdamer symbolic calculus, equation solving, LaTeX, algebraic equivalence
  const deriv = differentiateExpression('x^3 + 2*x', 'x')
  assert.ok(deriv && areExpressionsEquivalent(deriv, '3*x^2 + 2'), `unexpected derivative: ${deriv}`)

  const integ = integrateExpression('3*x^2', 'x')
  assert.ok(integ && areExpressionsEquivalent(integ, 'x^3'), `unexpected integral: ${integ}`)

  const linearRoots = solveSymbolicEquation('2*x + 6 = 14', 'x')
  assert.deepEqual(linearRoots, ['4'])

  const quadRoots = solveSymbolicEquation('x^2 - 5*x + 6 = 0', 'x').sort()
  assert.deepEqual(quadRoots, ['2', '3'])

  const fromLatex = latexToExpression('\\frac{x^2 + 2x}{x}')
  assert.ok(fromLatex && areExpressionsEquivalent(fromLatex, 'x + 2'), `unexpected latex parse: ${fromLatex}`)

  assert.equal(areExpressionsEquivalent('(x + 1)^2', 'x^2 + 2*x + 1'), true)
  assert.equal(areExpressionsEquivalent('x^2 + 1', 'x^2 + 2'), false)
  console.log('✓ T10b: nerdamer symbolic calculus, solver, LaTeX & equivalence checks passed')

  // 3. T11 — ExcelJS multi-sheet workbook with real live Excel formulas
  const xlsxBuf = await buildXlsxBuffer({
    title: 'Honolulu Housing Supply Model',
    subtitle: 'ECON 301 · Quantitative Appendix',
    tables: [
      {
        sheetName: 'Permits by Year',
        headers: ['Year', 'Units', 'Avg Rent', 'Vacancy'],
        rows: [
          ['2021', '1,820', '$2,150.00', '4.2%'],
          ['2022', '1,640', '$2,280.00', '3.8%'],
          ['2023', '1,420', '$2,390.00', '3.5%']
        ],
        summaryFormulas: true
      }
    ]
  })
  assert.ok(xlsxBuf.length > 4096, `expected valid xlsx buffer, got ${xlsxBuf.length} bytes`)

  // Read back with ExcelJS to prove real formulas & parsed numbers
  const wbRead = new ExcelJS.Workbook()
  await wbRead.xlsx.load(xlsxBuf as any)
  assert.equal(wbRead.worksheets.length, 2, 'should have Summary + data sheet')
  const dataSheet = wbRead.getWorksheet('Permits by Year')
  assert.ok(dataSheet, 'data worksheet should exist')
  assert.equal(dataSheet!.getCell('B2').value, 1820)
  assert.equal(dataSheet!.getCell('C2').value, 2150)
  const sumCell = dataSheet!.getCell('B5').value as { formula?: string }
  const avgCell = dataSheet!.getCell('C6').value as { formula?: string }
  assert.equal(sumCell?.formula, 'SUM(B2:B4)')
  assert.equal(avgCell?.formula, 'AVERAGE(C2:C4)')

  const bp: DeliverableBlueprint = {
    title: 'Housing Brief',
    subtitle: 'ECON 301',
    kind: 'presentation',
    slides: [
      {
        heading: 'Permit Volume',
        bullets: ['Permits fell 18%'],
        speakerNotes: 'Notes',
        layout: 'table',
        tableRows: [
          ['Year', 'Units'],
          ['2022', '1640'],
          ['2023', '1420']
        ]
      },
      {
        heading: 'Qualitative Comparison',
        bullets: ['Text only'],
        speakerNotes: 'Notes',
        layout: 'table',
        tableRows: [
          ['Policy', 'Pros', 'Cons'],
          ['Upzoning', 'More supply', 'Local opposition'],
          ['Subsidy', 'Immediate relief', 'Fiscal cost']
        ]
      }
    ],
    sections: [],
    citations: [],
    humanStepsRemaining: []
  }
  const extracted = extractQuantTablesFromBlueprint(bp)
  assert.equal(extracted.length, 1, 'should extract numeric table and skip pure-text table')
  assert.equal(extracted[0].sheetName, 'Permit Volume')
  console.log('✓ T11: ExcelJS live-formula workbook generation, read-back & blueprint table extraction passed')

  // 4. T12 — Flywheel-ready sanitized task telemetry ledger
  const tmp = mkdtempSync(join(tmpdir(), 'autofill-telemetry-'))
  try {
    const ledgerPath = join(tmp, 'task-telemetry.jsonl')
    const tracker = new TaskTelemetryTracker(ledgerPath)
    tracker.startTask({ taskId: 'task-1', course: 'ECON 301', taskType: 'copilot-prep', voiceActive: true })
    tracker.recordUsage({
      provider: 'gemini',
      model: 'gemini-3.5-flash',
      tier: 'deep',
      taskRole: 'deliverable',
      usedBackup: false,
      latencyMs: 1200,
      usage: { promptTokens: 4000, cachedReadTokens: 2000, completionTokens: 1200, estimatedCostUsd: 0.0024 },
      estimatedCacheSavingsUsd: 0.0006
    })
    tracker.annotate({ deliverableKind: 'paper', genreBlueprintId: 'econ-policy-memo', proseLintScore: 88 })
    const rec1 = tracker.finishTask('completed')
    assert.ok(rec1 && rec1.llmCalls === 1 && rec1.cachedReadTokens === 2000)

    tracker.startTask({ taskId: 'task-2', course: 'CHEM 272', taskType: 'fillable', voiceActive: false })
    tracker.recordUsage({
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      tier: 'turbo',
      taskRole: 'scan',
      usedBackup: false,
      latencyMs: 280,
      usage: { promptTokens: 1000, cachedReadTokens: 0, completionTokens: 200, estimatedCostUsd: 0.0001 },
      estimatedCacheSavingsUsd: 0
    })
    tracker.finishTask('needs-review')

    const records = readRecentTelemetry(ledgerPath)
    assert.equal(records.length, 2)
    const summary = summarizeTelemetryLedger(records)
    assert.equal(summary.totalTasks, 2)
    assert.equal(summary.completedTasks, 1)
    assert.equal(summary.cacheHitRatio, 0.4)
    assert.equal(summary.avgProseLintScore, 88)
    assert.ok(summary.totalCacheSavingsUsd > 0)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log('✓ T12: Flywheel telemetry tracker, JSONL persistence & aggregation passed')

  console.log('\nALL WAVE 4 STEM & TELEMETRY TESTS PASSED (4/4)')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
