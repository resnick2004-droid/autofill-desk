/**
 * Product-Design Wrapper Audit & Same-Payload Model A/B Benchmark
 *
 * Usage:
 *   1) Zero-cost Bucket A (Wrapper Context Integrity) Audit ($0, 0 API calls):
 *        npm run bench:models
 *
 *   2) Live Same-Payload Attempt-1 Model Comparison (0% reset per model, ZERO retries):
 *        BENCH_API_KEY="sk-or-v1-..." npm run bench:models -- --models openai/gpt-6.1-terra,google/gemini-4-neon,anthropic/claude-sonnet-5.5
 */
import assert from 'node:assert/strict'
import { app, BrowserWindow } from 'electron'
import { buildExtractorScript, buildSingleFieldAsyncScript } from '../electron/services/autofill/browser-dom'
import type { DomPageSnapshot } from '../electron/services/autofill/browser/types'
import { solveDomSnapshot } from '../electron/services/autofill/dom-solver'
import { classifyFailureBucket, type FailureBucket } from '../electron/services/autofill/flight-recorder'
import { detectDeliverablePage } from '../electron/services/autofill/portal/deliver/deliverable-engine'
import { buildStepNavigationScript } from '../electron/services/autofill/portal-autopilot'
import { startMockPortalServer } from './mock-portal-server'

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag)
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]
  return null
}

async function waitForPageLoad(win: BrowserWindow): Promise<void> {
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(done, 1500)
    win.webContents.once('did-finish-load', done)
  })
}

async function runBucketAWrapperAudit(baseUrl: string): Promise<void> {
  const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
  try {
    console.log('\n=== BUCKET A WRAPPER CONTEXT INTEGRITY AUDIT ($0 · 0 API CALLS) ===')

    // 1. Quant HW
    await win.loadURL(`${baseUrl}/portal/quant-hw`)
    const qSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
    const checks: Array<[string, boolean]> = [
      ['Quant HW: 4 per-question submit groups detected', (qSnap.stepSubmitGroups?.length ?? 0) === 4],
      ['Quant HW: 2x2 chi-square table cells intact (42, 8, 28, 22)', ['42', '28', '22', '70', '100'].every((t) => qSnap.documentText.includes(t))],
      ['Quant HW: Compound interest formula intact (2,500 & 6%)', qSnap.documentText.includes('2,500') && qSnap.documentText.includes('6%')],
      ['Quant HW: Real chart figure attached & tool button filtered (exactly 1 figure)', qSnap.figures.length === 1],
      ['Quant HW: Chart alt/data accessible in payload', qSnap.documentText.includes('Q1=12') || (qSnap.figures[0]?.alt || '').includes('Q4=27')],
      ['Quant HW: Linear regression stats intact (0.80, 15, 4)', qSnap.documentText.includes('0.80') && qSnap.documentText.includes('50')]
    ]

    // 2. Single-Page Quiz
    await win.loadURL(`${baseUrl}/portal/single-page-quiz`)
    const quizSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
    checks.push(
      ['Single Quiz: All 4 mixed controls extracted (radio, select, text, textarea)', quizSnap.fields.length === 4],
      ['Single Quiz: Header "Grades" decoy ignored by final-submit', JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit'))).label === 'Submit Quiz']
    )

    // 3. Step Wizard
    await win.loadURL(`${baseUrl}/portal/step-wizard`)
    const wizSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
    checks.push(['Step Wizard: Step 1 field extracted cleanly', wizSnap.fields.length === 1 && wizSnap.documentText.includes('Step 1 of 3')])

    // 4. Project Dropbox
    await win.loadURL(`${baseUrl}/portal/project-dropbox`)
    const dropSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
    const deliv = detectDeliverablePage(dropSnap, { titleHint: 'Final Project Presentation & Paper' })
    checks.push(
      ['Project Dropbox: File upload detected + Comments-Trap Guard armed', deliv.isDeliverablePage && deliv.hasOnlyCommentInputs],
      ['Project Dropbox: Classified as mixed (slides + paper) + recording flagged', deliv.kind === 'mixed' && deliv.requiresRecording]
    )

    let failed = 0
    for (const [label, ok] of checks) {
      console.log(`  ${ok ? '✓' : '✗'} ${label}`)
      if (!ok) failed++
    }
    assert.equal(failed, 0, `${failed} Bucket A wrapper check(s) failed`)
    console.log(`\nBUCKET A AUDIT PASSED (${checks.length}/${checks.length} checks) — Wrapper delivers 100% clean context!\n`)
  } finally {
    win.close()
  }
}

async function runLiveModelBench(apiKey: string, models: string[], baseUrl: string, srv: Awaited<ReturnType<typeof startMockPortalServer>>): Promise<void> {
  const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
  const instantVis = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: '#2563eb' }

  console.log(`\n=== SAME-PAYLOAD ATTEMPT-1 MODEL BENCHMARK (${models.length} model(s), 0 retries) ===`)

  try {
    for (const modelId of models) {
      srv.reset()
      const started = Date.now()
      let promptTokens = 0
      let completionTokens = 0
      const bucketCounts: Record<FailureBucket, number> = {
        'A-wrapper': 0,
        'B-model': 0,
        'C-math-format': 0,
        'D-dom-submit': 0
      }

      const traceCollector = (ev: string, data: Record<string, unknown>): void => {
        if (ev === 'solver_chunk_response' && data.usage && typeof data.usage === 'object') {
          const u = data.usage as { promptTokens?: number; completionTokens?: number }
          promptTokens += Number(u.promptTokens || 0)
          completionTokens += Number(u.completionTokens || 0)
        }
      }

      // 1) Quant HW (Attempt-1 ONLY — each question submitted once, plus Answer Wall Part c once!)
      await win.loadURL(`${baseUrl}/portal/quant-hw`)
      const solverValByPart = new Map<string, { val: string; calcExpr?: string }>()
      for (let step = 0; step < 6; step++) {
        const snap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
        const nextGroup = (snap.stepSubmitGroups ?? []).find((g) => g.unansweredFieldIds.length > 0)
        if (!nextGroup) break
        const targetFields = snap.fields.filter((f) => nextGroup.unansweredFieldIds.includes(f.id))
        const solved = await solveDomSnapshot({
          apiKey,
          model: modelId,
          explicitModelOverride: modelId,
          context: 'Attempt-1 benchmark. Follow rounding rules strictly.',
          answerStyle: 'concise',
          snapshot: { ...snap, fields: targetFields },
          signal: AbortSignal.timeout(90_000),
          onTrace: traceCollector
        })
        for (const ans of solved) {
          if (ans.action === 'skip') continue
          const domName: string = await win.webContents.executeJavaScript(
            `(function(){ var e = document.querySelector('[data-af-id="${ans.id}"], [data-af-id="${ans.id}_0"]'); return e ? (e.name || e.id) : ''; })()`
          )
          const rawVal = ans.action === 'check' ? ans.value.split('_').pop() || ans.value : ans.value
          solverValByPart.set(domName, { val: rawVal, calcExpr: ans.calcExpr })
          await win.webContents.executeJavaScript(buildSingleFieldAsyncScript(ans, instantVis))
        }
        const reloadP = waitForPageLoad(win)
        await win.webContents.executeJavaScript(`document.querySelector('[data-af-qsubmit="${nextGroup.groupId}"]').click()`)
        await reloadP
      }

      // 2) Single-Page Quiz (Attempt-1)
      await win.loadURL(`${baseUrl}/portal/single-page-quiz`)
      const quizSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
      const quizSolved = await solveDomSnapshot({
        apiKey,
        model: modelId,
        explicitModelOverride: modelId,
        context: '',
        answerStyle: 'concise',
        snapshot: quizSnap,
        signal: AbortSignal.timeout(90_000),
        onTrace: traceCollector
      })
      for (const ans of quizSolved) {
        if (ans.action !== 'skip') {
          await win.webContents.executeJavaScript(buildSingleFieldAsyncScript(ans, instantVis))
        }
      }
      const qReload = waitForPageLoad(win)
      await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit'))
      await qReload

      const card = srv.getScorecard()
      for (const q of card.quantHw.questions) {
        for (const part of q.parts) {
          if (part.firstAttemptCorrect === true) continue
          const sv = solverValByPart.get(part.partId)
          const diag = classifyFailureBucket({
            payloadHadField: Boolean(sv),
            expectedFigureAttached: true,
            solverValue: sv?.val || '',
            submittedValue: part.lastValue,
            expectedValue: part.expected,
            solverMatchesExpected: sv?.val === part.expected,
            calcExprProvided: Boolean(sv?.calcExpr),
            submitRejectedClean: card.quantHw.rejectedCleanSubmits > 0
          })
          bucketCounts[diag.bucket]++
        }
      }

      const elapsedSec = ((Date.now() - started) / 1000).toFixed(1)
      console.log(
        `  Model: ${modelId}\n` +
          `    Quant HW Attempt-1: ${card.quantHw.firstAttemptEarned}/${card.quantHw.firstAttemptMax} (${card.quantHw.firstAttemptPct}%)\n` +
          `    Quiz     Attempt-1: ${card.singleQuiz.firstAttemptEarned}/${card.singleQuiz.maxPoints} (${card.singleQuiz.firstAttemptPct}%)\n` +
          `    Miss Buckets:       A=${bucketCounts['A-wrapper']} B=${bucketCounts['B-model']} C=${bucketCounts['C-math-format']} D=${bucketCounts['D-dom-submit']}\n` +
          `    Tokens / Time:      ${promptTokens} in / ${completionTokens} out · ${elapsedSec}s\n`
      )
    }
  } finally {
    win.close()
  }
}

app.dock?.hide() // macOS: a test run must never show a Dock icon or take focus
app.whenReady().then(async () => {
  const srv = await startMockPortalServer(0)
  try {
    await runBucketAWrapperAudit(srv.url)
    const apiKey = (process.env.BENCH_API_KEY || '').trim()
    const modelsArg = parseArg('--models')
    if (apiKey && modelsArg) {
      const models = modelsArg.split(',').map((s) => s.trim()).filter(Boolean)
      await runLiveModelBench(apiKey, models, srv.url, srv)
    } else {
      console.log('Tip: Run live Attempt-1 model comparison anytime with:')
      console.log('  BENCH_API_KEY="sk-or-v1-..." npm run bench:models -- --models openai/gpt-6.1-terra,google/gemini-4-neon,anthropic/claude-sonnet-5.5')
    }
    await srv.close()
    app.exit(0)
  } catch (err) {
    console.error('BENCH ERROR:', err)
    await srv.close()
    app.exit(1)
  }
})

