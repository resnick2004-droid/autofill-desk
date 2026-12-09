import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { buildExtractorScript, buildSingleFieldAsyncScript } from '../electron/services/autofill/browser-dom'
import { evaluateSafeCalcExpr, parseSolverJsonWithRepair } from '../electron/services/autofill/calc-engine'
import {
  classifyFailureBucket,
  redactUrlForTrace
} from '../electron/services/autofill/flight-recorder'
import {
  detectProviderFromKey,
  generateStructuredJson,
  providerDisplayName,
  resolveModelForProvider
} from '../electron/services/autofill/llm-router'
import {
  getProviderCooldownRemainingMs,
  keyFingerprint,
  resetRateLimitPacerForTests
} from '../electron/services/autofill/rate-limit'
import {
  detectDeliverablePage,
  writeDeliverableFiles
} from '../electron/services/autofill/portal/deliverable-engine'
import { extractTextFromBuffer } from '../electron/services/autofill/portal/document-extractor'
import { assessAssignmentContextNeed } from '../electron/services/autofill/portal/reactive-grounding'
import { isLoginWallSnapshot } from '../electron/services/autofill/portal/course-discovery'
import { buildStepNavigationScript, mergeMissionPlans } from '../electron/services/autofill/portal-autopilot'
import { startMockPortalServer } from './mock-portal-server'

function runUnitTests(): void {
  // 1) Exact chi-square 9-cell calculator precision
  const chiSq = evaluateSafeCalcExpr(
    '(10-10.602)**2/10.602 + (14-12.430)**2/12.430 + (10-10.968)**2/10.968 + ' +
      '(12-9.355)**2/9.355 + (12-10.968)**2/10.968 + (6-9.677)**2/9.677 + ' +
      '(7-9.043)**2/9.043 + (8-10.602)**2/10.602 + (14-9.355)**2/9.355',
    3
  )
  assert.equal(chiSq, '5.967', 'Expected exact 9-cell chi-square 5.967')
  assert.equal(evaluateSafeCalcExpr('Math.sqrt(16) + Math.pow(2, 3)'), '12')
  // Reject unsafe code injection
  assert.equal(evaluateSafeCalcExpr('process.exit(1)'), null)
  assert.equal(evaluateSafeCalcExpr('globalThis.foo'), null)
  assert.equal(evaluateSafeCalcExpr('1; alert(1)'), null)

  // 2) Resilient JSON repair (direct, fenced, and truncated mid-array MAX_TOKENS)
  const direct = parseSolverJsonWithRepair('{"answers":[{"id":"af_1","action":"fill","value":"0.01"}]}')
  assert.equal(direct.repaired, false)
  assert.equal(direct.parsed?.answers?.length, 1)

  const fenced = parseSolverJsonWithRepair(
    '```json\n{"answers":[{"id":"af_1","action":"fill","value":"5.967"}]}\n```'
  )
  assert.equal(fenced.repaired, true)
  assert.equal(fenced.parsed?.answers?.length, 1)

  const truncated = parseSolverJsonWithRepair(
    '{"answers":[{"id":"af_1","action":"fill","value":"5.967"},{"id":"af_2","action":"check","value":"af_2_1"},{"id":"af_3","action":"fill","value":"truncat'
  )
  assert.equal(truncated.repaired, true)
  assert.equal(truncated.parsed?.answers?.length, 2, 'Should salvage 2 complete answers before truncation')

  // 3) Secret redaction for flight logs
  assert.equal(
    redactUrlForTrace('https://www.webassign.net/v4cgi/student.pl?UserPass=SECRET_TOKEN&dep=123'),
    'https://www.webassign.net/v4cgi/student.pl'
  )

  // 4) Semantic announcement + assignment deduplication (while preserving CH10 vs CH11)
  const merged = mergeMissionPlans(null, {
    id: 1,
    portalTitle: 'Lamaku',
    portalUrl: 'https://lamaku.hawaii.edu/d2l/home',
    scannedAt: Date.now(),
    pacingMode: 'balanced',
    status: 'awaiting-approval',
    summary: '',
    currentItemId: null,
    items: [
      {
        id: 'a1',
        title: 'Final Project Presentation Reminder',
        course: 'ANTH/SUST-335',
        bucket: 'announcement',
        itemType: 'announcement',
        importance: 'high',
        importanceReason: 'Reminder',
        dueLabel: 'Dec 11',
        dueAt: '2026-12-11T23:59:00',
        summary: 'Bring talking points.',
        url: 'https://lamaku.hawaii.edu/d2l/home',
        completionMode: 'fill-and-review',
        selected: false,
        status: 'pending'
      },
      {
        id: 't1',
        title: 'FINAL PROJECT PRESENTATION',
        course: 'ANTH/SUST-335-001',
        bucket: 'task',
        itemType: 'project',
        importance: 'critical',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 11, 2026 11:59 PM',
        dueAt: '2026-12-11T23:59:00',
        summary: 'Submit deck.',
        url: 'https://lamaku.hawaii.edu/d2l/lms/dropbox/123',
        completionMode: 'fill-and-review',
        selected: false,
        status: 'pending'
      },
      {
        id: 't2',
        title: 'CH10 H.W.',
        course: 'ECON-321',
        bucket: 'task',
        itemType: 'homework',
        importance: 'high',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 10',
        dueAt: '2026-12-10T23:59:00',
        summary: 'Ch 10',
        url: 'https://www.webassign.net/a',
        completionMode: 'fill-and-submit',
        selected: true,
        status: 'pending'
      },
      {
        id: 't3',
        title: 'CH11 H.W.',
        course: 'ECON-321',
        bucket: 'task',
        itemType: 'homework',
        importance: 'high',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 12',
        dueAt: '2026-12-12T23:59:00',
        summary: 'Ch 11',
        url: 'https://www.webassign.net/b',
        completionMode: 'fill-and-submit',
        selected: true,
        status: 'pending'
      }
    ]
  })
  assert.equal(merged.items.length, 3, 'Announcement+Assignment should merge while CH10 & CH11 stay separate')
  console.log('✓ Unit tests passed (calc-engine, JSON repair, URL redaction, semantic dedup)')
}

async function runLlmRouterTests(): Promise<void> {
  assert.equal(detectProviderFromKey('AIzaSyFakeGeminiKey12345'), 'gemini')
  assert.equal(detectProviderFromKey('sk-or-v1-fake-openrouter'), 'openrouter')
  assert.equal(detectProviderFromKey('sk-ant-api03-fake-claude'), 'anthropic')
  assert.equal(detectProviderFromKey('sk-proj-fake-openai'), 'openai')
  assert.equal(providerDisplayName('openrouter'), 'OpenRouter')

  // Verify 5-Role late-2026 Pareto model routing
  assert.equal(resolveModelForProvider('openrouter', 'turbo', undefined, 'scan'), 'anthropic/claude-haiku-5.5')
  assert.equal(resolveModelForProvider('openrouter', 'turbo', undefined, 'solve-turbo'), 'openai/gpt-6.1-terra')
  assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'solve-deep'), 'google/gemini-4-neon')
  assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'deliverable'), 'anthropic/claude-sonnet-5.5')
  assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'solve-deep'), 'claude-opus-5.5')
  assert.equal(resolveModelForProvider('gemini', 'deep', undefined, 'deliverable'), 'gemini-3.5-flash')
  assert.equal(resolveModelForProvider('gemini', 'turbo', undefined, 'solve-turbo'), 'gemini-3.5-flash-lite')

  // Verify deterministic Bucket A / B / C / D root-cause classifier
  assert.equal(
    classifyFailureBucket({
      payloadHadField: false,
      expectedFigureAttached: true,
      solverValue: '',
      submittedValue: '',
      expectedValue: '5.967',
      solverMatchesExpected: false
    }).bucket,
    'A-wrapper'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '5.967',
      submittedValue: '3.376',
      expectedValue: '5.967',
      solverMatchesExpected: true
    }).bucket,
    'D-dom-submit'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '18.324',
      submittedValue: '18.324',
      expectedValue: '15.188',
      solverMatchesExpected: false,
      calcExprProvided: false
    }).bucket,
    'C-math-format'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '0',
      submittedValue: '0',
      expectedValue: '3',
      solverMatchesExpected: false,
      calcExprProvided: true
    }).bucket,
    'B-model'
  )

  // 7) External platform stale /logout & session-expired wall detection (zero password inputs)
  assert.equal(
    isLoginWallSnapshot({
      url: 'https://account.cengage.com/logout/success',
      title: 'Logout - Cengage Learning',
      pageText: 'You have been logged out of Cengage. Close this window or log back in.',
      links: [],
      hasPasswordInput: false,
      capturedAt: Date.now()
    }),
    true,
    'Stale /logout/success page must be detected as a login wall even without password inputs'
  )
  assert.equal(
    isLoginWallSnapshot({
      url: 'https://portal.edu/d2l/common/dialogs/quickLink/quickLink.d2l?ou=123',
      title: 'Launch External Tool',
      pageText: 'Click Launch External Tool to open your courseware via Single Sign-On.',
      links: [{ text: 'Launch External Tool', href: 'https://portal.edu/lti/launch', context: '' }],
      hasPasswordInput: false,
      capturedAt: Date.now()
    }),
    false,
    'LTI airlock launch page must NOT be mistaken for a login wall'
  )

  // Local mock server: OpenAI endpoint returns HTTP 429; OpenRouter backup returns HTTP 200 JSON!
  resetRateLimitPacerForTests()
  let primaryHits = 0
  let backupHits = 0
  const mockLlm = http.createServer((req, res) => {
    if (req.url === '/primary') {
      primaryHits++
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded (429)' } }))
      return
    }
    backupHits++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ answers: [{ id: 'af_1', value: '42' }] }) }, finish_reason: 'stop' }]
      })
    )
  })
  await new Promise<void>((r) => mockLlm.listen(0, '127.0.0.1', () => r()))
  const addr = mockLlm.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  try {
    const primaryKey = 'sk-proj-primary-rate-limited'
    const backupKey = 'sk-or-v1-backup-healthy'
    const fp = keyFingerprint(primaryKey)
    assert.ok(
      fp.length > 0 && !fp.includes('sk-proj') && !fp.includes('primary'),
      'keyFingerprint must never expose raw key characters'
    )

    // 1) Primary returns HTTP 429 -> fails over to Backup and records Primary cooldown
    let failoverFired = false
    const res = await generateStructuredJson({
      apiKey: primaryKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_1',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        openai: `http://127.0.0.1:${port}/primary`,
        openrouter: `http://127.0.0.1:${port}/backup`
      },
      onFailover: (from, to) => {
        if (from === 'openai' && to === 'openrouter') failoverFired = true
      }
    })
    assert.equal(failoverFired, true, 'Expected instant failover callback from openai -> openrouter')
    assert.equal(res.usedBackup, true)
    assert.equal(res.provider, 'openrouter')
    assert.ok(res.text.includes('"42"'))
    assert.equal(primaryHits, 1, 'First call should hit primary once before failing over')
    assert.equal(backupHits, 1, 'First call should fall back to backup once')
    assert.ok(
      getProviderCooldownRemainingMs('openai', primaryKey) > 0,
      'Primary cooldown must be recorded after HTTP 429'
    )

    // 2) Second immediate call with same Primary + Backup keys routes DIRECTLY to Backup (0 primary calls!)
    primaryHits = 0
    backupHits = 0
    let directCooldownReason = ''
    const res2 = await generateStructuredJson({
      apiKey: primaryKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_2',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        openai: `http://127.0.0.1:${port}/primary`,
        openrouter: `http://127.0.0.1:${port}/backup`
      },
      onFailover: (from, to, reason) => {
        if (from === 'openai' && to === 'openrouter') directCooldownReason = reason
      }
    })
    assert.equal(res2.usedBackup, true, 'Second call during cooldown must use backup')
    assert.equal(res2.provider, 'openrouter')
    assert.equal(primaryHits, 0, 'Second call during active cooldown must make 0 calls to primary')
    assert.equal(backupHits, 1, 'Second call during active cooldown must route directly to backup')
    assert.ok(directCooldownReason.includes('cooldown'), 'Expected cooldown failover notification reason')
    assert.ok(res2.text.includes('"42"'))

    console.log(
      '✓ LLM Router tests passed (4-provider key detection + instant HTTP 429 failover + cooldown direct-to-backup routing)'
    )
  } finally {
    resetRateLimitPacerForTests()
    await new Promise<void>((r) => mockLlm.close(() => r()))
  }
}

const WEBASSIGN_FIXTURE_HTML = `<!doctype html><html><body>
  <header><nav><button type="button" id="nav-grades">Grades</button></nav></header>
  <h1>CH11 H.W. — WebAssign</h1>
  <div class="question" id="q1">
    <h3>1. [– / 5 Points] DETAILS</h3>
    <span class="wa-mark-correct" aria-label="Correct" style="display:none">✓</span>
    <p>Test H<sub>0</sub> at alpha = 10<sup>-3</sup></p>
    <img width="140" height="42" alt="A button hyperlink to the SALT program that reads: Use SALT." src="https://example.com/salt.png" />
    <label for="q1a">Part (a): Sample mean</label>
    <input id="q1a" type="text" value="14.2" />
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q2">
    <h3>2. [8 / 9 Points] DETAILS · 1 of 5 submissions used</h3>
    <div class="part">
      <span class="outer"><span class="inner"><input id="q2a" type="text" value="0.05" /></span></span>
      <span class="mark"><img width="16" height="16" alt="Correct: Your answer is correct." src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" /></span>
    </div>
    <div class="part">
      <span class="outer"><span class="inner"><input id="q2b" type="text" value="3.376" /></span></span>
      <span class="mark"><img width="16" height="16" alt="Incorrect: Your answer is incorrect." src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" /></span>
    </div>
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q3">
    <h3>3. [2 / 5 Points] DETAILS · 4 of 5 submissions used</h3>
    <div>
      <input id="q3a" type="text" value="0.99" />
      <span class="wa-mark-incorrect" aria-label="Incorrect">✗</span>
    </div>
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q4">
    <h3>4. [– / 4 Points] DETAILS</h3>
    <input id="q4a" type="text" />
    <div id="q4b-wrap" style="display:none"><input id="q4b" type="text" aria-label="Part b" /></div>
    <button type="button" onclick="if(document.getElementById('q4a').value) document.getElementById('q4b-wrap').style.display='block';">Submit Answer</button>
  </div>
</body></html>`

async function runDomTests(): Promise<void> {
  const win = new BrowserWindow({ show: false, width: 1000, height: 800 })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(WEBASSIGN_FIXTURE_HTML))
  const script = buildExtractorScript()
  const snap = JSON.parse(await win.webContents.executeJavaScript(script))

  assert.equal(snap.stepSubmitGroups.length, 4)
  const [g1, g2, g3, g4] = snap.stepSubmitGroups
  assert.equal(g1.submissionState, 'unsubmitted', 'Q1 hidden grade icon must not override [– / 5 Points]')
  assert.equal(g1.filledInputCount, 1)
  assert.equal(g2.submissionState, 'submitted')
  assert.equal(g2.incorrectFieldIds.length, 1, 'Q2 nested-span text input with sibling [IMG: Incorrect] must be caught')
  assert.equal(g2.remainingAttempts, 4)
  assert.equal(g3.remainingAttempts, 1, 'Q3 last safety attempt must parse as 1')
  assert.equal(g4.unansweredFieldIds.length, 1)
  assert.equal(snap.figures.length, 0, 'Use SALT button hyperlink image must be filtered out')
  assert.ok(snap.documentText.includes('H_0') && snap.documentText.includes('10^(-3)'))
  assert.ok(snap.documentText.includes('[ALREADY CORRECT: "0.05"]'))
  assert.ok(snap.documentText.includes('PREVIOUS_WRONG_ANSWER="3.376"'))

  // Answer-wall unlock simulation on Q4
  await win.webContents.executeJavaScript(`
    document.getElementById('q4a').value = '4';
    document.querySelector('[data-af-qsubmit="Q4"]').click();
  `)
  const snapAfter = JSON.parse(await win.webContents.executeJavaScript(script))
  assert.equal(snapAfter.stepSubmitGroups[3].unansweredFieldIds.length, 1, 'Part (b) should unlock after Q4 Submit Answer')
  assert.ok(snapAfter.fields.some((f: { label: string }) => f.label === 'Part b'))

  // Ensure final-submit NEVER clicks a top-bar "Grades" navigation button
  const finNav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit')))
  assert.equal(finNav.kind, 'none', 'final-submit must never click a header/nav Grades link')
  win.close()
  console.log('✓ Headless Electron DOM tests passed (nested-span feedback, hidden icons, attempts, SALT filter, answer-wall, Grades-nav guard)')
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

async function runMockPortalE2ETests(): Promise<void> {
  const srv = await startMockPortalServer(0)
  const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
  const instantVis = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: '#2563eb' }

  try {
    // ── Archetype 1: Multi-Part Quant HW (Dirty Tracker + Calc Engine + Answer Wall + POST Reload) ──
    await win.loadURL(`${srv.url}/portal/quant-hw`)
    const quantAnswers: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      mq1_chi2: {
        action: 'fill',
        value: evaluateSafeCalcExpr(
          '((42-35)**2/35) + ((8-15)**2/15) + ((28-35)**2/35) + ((22-15)**2/15)',
          3
        )!
      },
      mq1_df: { action: 'fill', value: '1' },
      mq1_pval: { action: 'check', value: '3' }, // index 3 = "P-value < 0.005" (unlocked after Part a/b submit!)
      mq2_fv: { action: 'fill', value: evaluateSafeCalcExpr('2500 * (1 + 0.06/4)**(4*5)', 2)! },
      mq2_interest: { action: 'fill', value: evaluateSafeCalcExpr('2500 * (1 + 0.06/4)**(4*5) - 2500', 2)! },
      mq3_peak: { action: 'check', value: '3' }, // Q4
      mq3_total: { action: 'fill', value: evaluateSafeCalcExpr('12 + 18 + 15 + 27', 0)! },
      mq4_slope: { action: 'fill', value: evaluateSafeCalcExpr('0.80 * (15 / 4)', 0)! },
      mq4_intercept: { action: 'fill', value: evaluateSafeCalcExpr('50 - 3 * 10', 0)! },
      mq4_dir: { action: 'select', value: 'Positive linear association' }
    }

    for (let step = 0; step < 8; step++) {
      const snap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
      assert.equal(snap.figures.length, 1, 'Only the real revenue bar chart figure should be extracted (not tool button)')
      const nextGroup = (snap.stepSubmitGroups as Array<{ groupId: string; unansweredFieldIds: string[] }>).find(
        (g) => g.unansweredFieldIds.length > 0
      )
      if (!nextGroup) break
      const targetFields = (snap.fields as Array<{ id: string; kind: string; label: string }>).filter((f) =>
        nextGroup.unansweredFieldIds.includes(f.id)
      )
      for (const f of targetFields) {
        const domName: string = await win.webContents.executeJavaScript(
          `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? (e.name || e.id) : ''; })()`
        )
        const plan = quantAnswers[domName]
        assert.ok(plan, `Expected answer plan for ${domName}`)
        const valueToApply =
          f.kind === 'radio-group' && plan.action === 'check'
            ? `${f.id}_${plan.value}`
            : plan.value
        const fillRes = JSON.parse(
          await win.webContents.executeJavaScript(
            buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: valueToApply }, instantVis)
          )
        )
        assert.equal(fillRes.ok, true, `Fill failed for ${domName}: ${fillRes.reason}`)
      }
      const reloadP = waitForPageLoad(win)
      await win.webContents.executeJavaScript(
        `document.querySelector('[data-af-qsubmit="${nextGroup.groupId}"]').click()`
      )
      await reloadP
    }

    // ── Archetype 2: Single-Page Graded Quiz + Header "Grades" Guard (1 Attempt Only) ──
    await win.loadURL(`${srv.url}/portal/single-page-quiz`)
    const quizSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
    assert.equal(quizSnap.fields.length, 4)
    const quizPlans: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      qz_q1: { action: 'check', value: '0' },
      qz_q2: { action: 'select', value: 'Central Limit Theorem' },
      qz_q3: { action: 'fill', value: evaluateSafeCalcExpr('1 - 0.35', 2)! },
      qz_q4: { action: 'fill', value: 'We reject the null hypothesis because the observed result is statistically significant.' }
    }
    for (const f of quizSnap.fields as Array<{ id: string; kind: string }>) {
      const domName: string = await win.webContents.executeJavaScript(
        `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? e.name : ''; })()`
      )
      const plan = quizPlans[domName]
      const val = f.kind === 'radio-group' ? `${f.id}_${plan.value}` : plan.value
      const res = JSON.parse(
        await win.webContents.executeJavaScript(
          buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: val }, instantVis)
        )
      )
      assert.equal(res.ok, true, `Quiz fill failed on ${domName}`)
    }
    const quizReload = waitForPageLoad(win)
    const quizSubNav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit')))
    assert.equal(quizSubNav.kind, 'clicked', 'final-submit must click Submit Quiz, not header Grades')
    await quizReload

    // ── Archetype 3: Multi-Step Wizard (3 Pages) ──
    await win.loadURL(`${srv.url}/portal/step-wizard`)
    const wizPlans: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      wiz_1: { action: 'check', value: '1' },
      wiz_2: { action: 'fill', value: evaluateSafeCalcExpr('(110 / 110) * 100', 0)! },
      wiz_3: { action: 'select', value: 'Expansionary monetary policy' }
    }
    for (let wStep = 1; wStep <= 3; wStep++) {
      const wSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
      assert.equal(wSnap.fields.length, 1, `Wizard step ${wStep} should have 1 field`)
      const f = wSnap.fields[0]
      const domName: string = await win.webContents.executeJavaScript(
        `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? e.name : ''; })()`
      )
      const plan = wizPlans[domName]
      const val = f.kind === 'radio-group' ? `${f.id}_${plan.value}` : plan.value
      const res = JSON.parse(
        await win.webContents.executeJavaScript(
          buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: val }, instantVis)
        )
      )
      assert.equal(res.ok, true)
      const navReload = waitForPageLoad(win)
      const navRes = JSON.parse(
        await win.webContents.executeJavaScript(
          buildStepNavigationScript(wStep < 3 ? 'advance' : 'final-submit')
        )
      )
      assert.equal(navRes.kind, 'clicked', `Wizard step ${wStep} should click Next/Finish`)
      await navReload
    }

    // ── Archetype 4: Non-Form Project Dropbox (Comments-Trap Guard + Real .pptx / .docx / Script Builder) ──
    await win.loadURL(`${srv.url}/portal/project-dropbox`)
    const dropSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
    assert.equal(dropSnap.hasFileUpload, true, 'Project dropbox must detect <input type="file">')
    const delivCheck = detectDeliverablePage(dropSnap, {
      titleHint: 'Final Project Presentation & Paper',
      itemTypeHint: 'Presentation'
    })
    assert.equal(delivCheck.isDeliverablePage, true, 'Must classify project dropbox as non-form deliverable')
    assert.equal(delivCheck.hasOnlyCommentInputs, true, 'Must recognize Dropbox Comments textarea as comment-only')
    assert.equal(delivCheck.kind, 'mixed', 'Must detect both Presentation & Paper requirements')
    assert.equal(delivCheck.requiresRecording, true, 'Must detect 5-minute spoken presentation requirement')

    const tempOut = mkdtempSync(join(tmpdir(), 'af-deliv-test-'))
    try {
      const summary = writeDeliverableFiles(
        {
          title: 'Renewable Energy Adoption in Hawaii',
          subtitle: 'SUST-335 Final Project',
          kind: 'mixed',
          slides: [
            {
              heading: 'Executive Thesis',
              bullets: ['Hawaii targets 100% renewable electricity by 2045', 'Solar + battery storage lead transition'],
              speakerNotes: 'Good morning everyone. Today I will examine Hawaii’s path to 100 percent clean energy.'
            },
            {
              heading: 'Policy Comparison',
              bullets: ['RPS mandates accelerated utility investment', 'Grid resilience remains key priority'],
              speakerNotes: 'Next, let us compare renewable portfolio standards across the islands.'
            }
          ],
          sections: [
            {
              heading: 'Introduction',
              paragraphs: ['Hawaii has one of the most ambitious clean energy mandates in the United States.']
            }
          ],
          citations: ['Hawaii State Energy Office (2025). Clean Energy Progress Report.'],
          humanStepsRemaining: [
            'Review slides in PowerPoint or Keynote',
            'Record your 5-minute spoken presentation using the Teleprompter Script',
            'Upload the .pptx file on the assignment submission page'
          ]
        },
        'SUST-335',
        tempOut
      )
      assert.equal(summary.files.length, 3, 'Should generate .pptx, Teleprompter .md, and .docx')
      const pptxFile = summary.files.find((f) => f.kind === 'pptx')!
      const docxFile = summary.files.find((f) => f.kind === 'docx')!
      const scriptFile = summary.files.find((f) => f.kind === 'script')!
      assert.ok(existsSync(pptxFile.path) && existsSync(docxFile.path) && existsSync(scriptFile.path))
      const pptxBuf = readFileSync(pptxFile.path)
      const docxBuf = readFileSync(docxFile.path)
      // Verify genuine PK\x03\x04 ZIP header & valid OOXML entry names
      assert.equal(pptxBuf.readUInt32LE(0), 0x04034b50, 'Generated .pptx must be a valid ZIP OOXML file')
      assert.ok(pptxBuf.toString('latin1').includes('ppt/slides/slide1.xml'))
      assert.ok(
        pptxBuf.toString('latin1').includes('ppt/notesSlides/notesSlide1.xml'),
        'Generated .pptx must embed native PowerPoint speaker notes'
      )
      assert.equal(docxBuf.readUInt32LE(0), 0x04034b50, 'Generated .docx must be a valid ZIP OOXML file')
      assert.ok(docxBuf.toString('latin1').includes('word/document.xml'))
      assert.ok(
        docxBuf.toString('latin1').includes('word/styles.xml'),
        'Generated .docx must include academic word/styles.xml'
      )
      assert.ok(readFileSync(scriptFile.path, 'utf8').includes('Teleprompter Speaker Script'))
      // Round-trip pure-Node document extraction on generated .pptx & .docx
      const extractedPptx = extractTextFromBuffer(pptxBuf, 'slides.pptx')
      assert.ok(
        extractedPptx.includes('Renewable Energy Adoption in Hawaii') &&
          extractedPptx.includes('100 percent clean energy'),
        'Document extractor must read both slide text and embedded speaker notes from .pptx'
      )
      const extractedDocx = extractTextFromBuffer(docxBuf, 'paper.docx')
      assert.ok(
        extractedDocx.includes('most ambitious clean energy mandates'),
        'Document extractor must read paragraphs from .docx'
      )
    } finally {
      rmSync(tempOut, { recursive: true, force: true })
    }

    // ── Reactive Grounding Triage + Chaos Web-Invariant Fixtures ──
    const selfContainedNeed = assessAssignmentContextNeed({
      title: 'CH11 H.W.',
      itemType: 'Homework',
      pageText: 'Compute the chi-square test statistic rounded to 3 decimal places.',
      pageUrl: 'https://www.webassign.net/web/Student/Assignment-Responses/last?dep=123',
      isDeliverable: false
    })
    assert.equal(selfContainedNeed.needed, false, 'Reactive grounding must stay dormant on self-contained WebAssign math')

    const rubricNeed = assessAssignmentContextNeed({
      title: 'FINAL PROJECT PRESENTATION',
      itemType: 'Presentation',
      pageText: 'Review the attached Capstone Rubric and apply Sen Capabilities Approach from Module 4.',
      pageUrl: `${srv.url}/portal/project-dropbox`,
      links: [
        {
          text: 'Download Capstone Rubric & Reading Requirements (.txt)',
          href: `${srv.url}/portal/rubric/capstone-rubric.txt`
        }
      ],
      isDeliverable: true
    })
    assert.equal(rubricNeed.needed, true, 'Reactive grounding must trigger on deliverable with attached rubric')
    assert.ok(
      rubricNeed.directAttachments.some((a) => a.url.includes('capstone-rubric.txt')),
      'Reactive grounding must detect direct attached rubric link'
    )

    // Chaos logout wall (0 password inputs) must be flagged as login wall
    await win.loadURL(`${srv.url}/portal/chaos-logout`)
    const chaosLogoutText = (await win.webContents.executeJavaScript(`document.body.innerText`)) as string
    const chaosLogoutTitle = await win.webContents.getTitle()
    assert.equal(
      isLoginWallSnapshot({
        url: win.webContents.getURL(),
        title: chaosLogoutTitle,
        pageText: chaosLogoutText,
        links: [],
        hasPasswordInput: false,
        capturedAt: Date.now()
      }),
      true,
      'Chaos /portal/chaos-logout must be detected as a login/session wall'
    )

    // Chaos slow SPA must hydrate assignments after spinner clears
    await win.loadURL(`${srv.url}/portal/chaos-slow-spa`)
    const initialBusy = (await win.webContents.executeJavaScript(
      `!!document.querySelector('[aria-busy="true"], [role="progressbar"]')`
    )) as boolean
    assert.equal(initialBusy, true, 'Chaos slow SPA should initially show busy/loading state')
    await new Promise((r) => setTimeout(r, 2100))
    const hydratedLinks = (await win.webContents.executeJavaScript(
      `document.querySelectorAll('a[href*="/portal/"]').length`
    )) as number
    assert.ok(hydratedLinks >= 2, 'Chaos slow SPA should hydrate >= 2 assignment links after settling')

    // ── Assert Server-Side First-Attempt Scorecard (Zero Retries Allowed!) ──
    const card = srv.getScorecard()
    assert.equal(card.quantHw.rejectedCleanSubmits, 0, 'Every text/radio/select control must trip strict dirty tracking!')
    assert.equal(card.quantHw.firstAttemptPct, 100, `Quant HW Attempt-1 must be 100%, got ${card.quantHw.firstAttemptPct}%`)
    assert.equal(card.quantHw.currentEarned, 10)
    assert.equal(card.singleQuiz.submitted, true)
    assert.equal(card.singleQuiz.hitDecoyGradesLink, false, 'Must NEVER click header Grades link!')
    assert.equal(card.singleQuiz.firstAttemptPct, 100)
    assert.equal(card.stepWizard.submitted, true)
    assert.equal(card.stepWizard.firstAttemptPct, 100)
    assert.equal(card.projectDropbox.commentTrapTriggered, false, 'Dropbox Comments box must NEVER be misfilled!')

    // Verify clean 0% reset works
    srv.reset()
    assert.equal(srv.getScorecard().quantHw.currentEarned, 0)
    assert.equal(srv.getScorecard().singleQuiz.submitted, false)

    console.log(
      '✓ Mock Multi-Portal E2E tests passed (Quant HW 10/10 Attempt-1 + Answer Wall + Strict Dirty-Tracker, Quiz 4/4 Attempt-1 + Grades guard, 3-Step Wizard 3/3 Attempt-1, Project Dropbox Comments-Trap Guard + Valid .pptx/.docx/Script, Clean 0% Reset)'
    )
  } finally {
    win.close()
    await srv.close()
  }
}

app.whenReady().then(async () => {
  try {
    runUnitTests()
    await runLlmRouterTests()
    await runDomTests()
    await runMockPortalE2ETests()
    console.log('\nALL AUTOFILL TESTS PASSED!')
    app.exit(0)
  } catch (err) {
    console.error('TEST FAILURE:', err)
    app.exit(1)
  }
})

