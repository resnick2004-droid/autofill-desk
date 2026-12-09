import assert from 'node:assert/strict'
import { app, BrowserWindow } from 'electron'
import { buildExtractorScript } from '../electron/services/autofill/browser-dom'
import { evaluateSafeCalcExpr, parseSolverJsonWithRepair } from '../electron/services/autofill/calc-engine'
import { redactUrlForTrace } from '../electron/services/autofill/flight-recorder'
import { buildStepNavigationScript, mergeMissionPlans } from '../electron/services/autofill/portal-autopilot'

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
  console.log('✓ Headless Electron DOM tests passed (nested-span feedback, hidden icons, attempts, SALT filter, answer-wall, Grades-nav guard)')
}

app.whenReady().then(async () => {
  try {
    runUnitTests()
    await runDomTests()
    console.log('\nALL AUTOFILL TESTS PASSED!')
    app.exit(0)
  } catch (err) {
    console.error('TEST FAILURE:', err)
    app.exit(1)
  }
})

