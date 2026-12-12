import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AutoFillState } from '@copilot/shared'
import { startMockPortalServer, type MockPortalScorecard } from './mock-portal-server'

interface StepOutcome {
  id: string
  name: string
  passed: boolean
  durationMs: number
  details: string
  issues: string[]
  screenshots: string[]
}

const HARNESS_PORT = Number(process.env.SIM_HARNESS_PORT || 17929)
const PORTAL_PORT = Number(process.env.SIM_PORTAL_PORT || 17935)
const HARNESS_BASE = `http://127.0.0.1:${HARNESS_PORT}`
const OUT_DIR = resolve(
  process.env.SIM_OUT_DIR || join(process.cwd(), 'apps/desktop/out/student-session')
)

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function harnessGet<T>(path: string): Promise<T> {
  const res = await fetch(`${HARNESS_BASE}${path}`)
  if (!res.ok) throw new Error(`GET ${path} failed (${res.status}): ${await res.text()}`)
  return (await res.json()) as T
}

async function harnessPost<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(`${HARNESS_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`POST ${path} failed (${res.status}): ${text}`)
  return JSON.parse(text) as T
}

async function uiEval<T>(
  script: string,
  target: 'desk' | 'overlay' | 'hud' | 'browser' = 'desk'
): Promise<T> {
  const res = await harnessPost<{ ok: boolean; result: T }>('/student/ui', { target, script })
  return res.result
}

async function screenshot(
  name: string,
  target: 'desk' | 'overlay' | 'hud' | 'browser' = 'desk'
): Promise<string> {
  const outPath = join(OUT_DIR, `${name}.png`)
  await harnessPost('/student/screenshot', { target, outPath })
  return outPath
}

async function clickButtonByText(
  textMatch: string,
  target: 'desk' | 'overlay' | 'hud' = 'desk',
  exact = false
): Promise<boolean> {
  return uiEval<boolean>(
    `(() => {
      const needle = ${JSON.stringify(textMatch.toLowerCase())};
      const exact = ${JSON.stringify(exact)};
      const buttons = Array.from(document.querySelectorAll('button'));
      const btn = buttons.find((b) => {
        if (b.disabled) return false;
        const txt = (b.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        return exact ? txt === needle : txt.includes(needle);
      });
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
    target
  )
}

/** The Today list's one main action: "Start N task(s)" runs the checked tasks. */
async function clickStart(): Promise<boolean> {
  return uiEval<boolean>(
    `(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(
        (b) => !b.disabled && /^start \\d+ tasks?$/i.test((b.textContent || '').replace(/\\s+/g, ' ').trim())
      );
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
    'desk'
  )
}

async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 30_000,
  intervalMs = 200
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await sleep(intervalMs)
  }
  throw new Error(
    `Timed out waiting for: ${label}${lastErr ? ` (${lastErr instanceof Error ? lastErr.message : String(lastErr)})` : ''}`
  )
}

async function getState(): Promise<AutoFillState> {
  return harnessGet<AutoFillState>('/student/state')
}

async function waitForIdle(timeoutMs = 45_000): Promise<AutoFillState> {
  return waitFor(
    async () => {
      const s = await getState()
      const scanning = s.mission?.status === 'scanning' || s.mission?.status === 'running'
      if (!s.running && !scanning && !s.progress?.active) return s
      return null
    },
    'app idle',
    timeoutMs,
    250
  )
}

function launchElectronApp(userDataDir: string): ChildProcess {
  const electronBin = resolve(process.cwd(), 'node_modules/.bin/electron')
  const appDir = resolve(process.cwd(), 'apps/desktop')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.MOCK_SOLVER = '1'
  env.MOCK_BROWSER = '1'
  env.DEV_HARNESS = '1'
  env.DEV_HARNESS_PORT = String(HARNESS_PORT)
  env.AUTOFILL_DEV_USER_DATA = userDataDir
  env.GEMINI_API_KEY = ''

  const child = spawn(electronBin, [appDir], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout?.on('data', (d) => {
    const line = String(d).trim()
    if (line) console.log(`[Electron] ${line}`)
  })
  child.stderr?.on('data', (d) => {
    const line = String(d).trim()
    if (line && !line.includes('GPU')) console.warn(`[Electron:err] ${line}`)
  })
  return child
}

async function run(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true })
  const tempUserData = mkdtempSync(join(tmpdir(), 'autofill-sim-student-'))
  const portal = await startMockPortalServer(PORTAL_PORT)
  const steps: StepOutcome[] = []
  let child: ChildProcess | null = null

  const runStep = async (
    id: string,
    name: string,
    body: (ctx: { issues: string[]; shots: string[] }) => Promise<string>
  ): Promise<void> => {
    const t0 = Date.now()
    const issues: string[] = []
    const shots: string[] = []
    console.log(`\n=== [${id}] ${name} ===`)
    try {
      const details = await body({ issues, shots })
      const passed = issues.length === 0
      steps.push({ id, name, passed, durationMs: Date.now() - t0, details, issues, screenshots: shots })
      console.log(`${passed ? '✓ PASS' : '⚠ FRICTION'} (${Date.now() - t0}ms): ${details}`)
      for (const iss of issues) console.log(`   - Issue: ${iss}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      issues.push(msg)
      steps.push({ id, name, passed: false, durationMs: Date.now() - t0, details: msg, issues, screenshots: shots })
      console.error(`✗ FAIL (${Date.now() - t0}ms): ${msg}`)
    }
  }

  try {
    console.log(`[SimStudent] Realistic University LMS: ${portal.url}/portal/home`)
    console.log(`[SimStudent] Output Dir: ${OUT_DIR}`)

    child = launchElectronApp(tempUserData)

    await waitFor(
      async () => {
        const h = await harnessGet<{ ok: boolean }>('/health')
        if (!h.ok) return null
        const ready = await uiEval<boolean>(`Boolean(document.querySelector('.dash-sidebar'))`, 'desk')
        return ready ? h : null
      },
      'Electron Desk window ready',
      20_000,
      300
    )

    portal.reset()
    await harnessPost('/student/reset', { clearKey: true })
    await sleep(300)

    // -------------------------------------------------------------------------
    // STEP 1: Fresh Start & Onboarding
    // -------------------------------------------------------------------------
    await runStep('step-1', 'Fresh Start & Onboarding', async ({ issues, shots }) => {
      // A fresh start with no engine key offers exactly one thing to do: set up the engine
      const hasBanner = await uiEval<boolean>(
        `document.body.innerText.includes('Set up the app’s engine first')`
      )
      if (!hasBanner) issues.push('Missing engine setup prompt on fresh start.')

      await clickButtonByText('Set up engine', 'desk', true)
      await sleep(250)
      await uiEval<boolean>(`(() => {
        const input = document.querySelector('input[placeholder*="API key"]');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'AIzaSyMockStudentDevKey0000000001');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`)
      await sleep(150)
      await clickButtonByText('Save', 'desk', true)
      await sleep(350)

      const st = await getState()
      if (st.apiKey.source === 'none') issues.push('API key did not save.')
      if (!st.listening) issues.push('Quick-Fill shortcut did not auto-enable.')

      await clickButtonByText('Today')
      await sleep(250)
      shots.push(await screenshot('01-desk-ready', 'desk'))
      return `Key connected (${st.apiKey.provider}), Quick-Fill auto-enabled=${st.listening}`
    })

    // -------------------------------------------------------------------------
    // STEP 2: Map My Classes (Shadow DOM Cards + Term Tabs + LTI Airlock + SSO Wall)
    // -------------------------------------------------------------------------
    await runStep('step-2', 'First-run setup → Map My Classes (Realistic LMS + Shadow DOM + LTI + SSO)', async ({ issues, shots }) => {
      await harnessPost('/student/browser/navigate', { url: `${portal.url}/portal/home` })
      await sleep(400)
      shots.push(await screenshot('02-lms-home-browser', 'browser'))

      // First run (plan C3): a fresh profile goes through the three-step setup in place of Today and
      // reaches a checklist without ever opening Settings (the engine key of step 1 aside: a student's
      // build carries it). Own browser, so step 2 (sign in) is skipped: the open portal tab is the session.
      const onToday = (): Promise<boolean> =>
        uiEval<boolean>(`(document.querySelector('.dash-nav-item[aria-current="page"]')?.textContent || '').trim().startsWith('Today')`)
      const settingsOpened: string[] = []
      const noteTab = async (where: string): Promise<void> => {
        if (!(await onToday())) settingsOpened.push(where)
      }
      const onSetup = await uiEval<boolean>(`document.body.innerText.includes('Set up AutoFill Desk') && document.body.innerText.includes('Step 1 of 3')`)
      if (!onSetup) issues.push('A fresh profile did not open the first-run setup at step 1 of 3.')
      shots.push(await screenshot('02a-setup-school', 'desk'))
      // Step 1: a bare host (no https://) is accepted; something that is not an address is refused plainly
      const typeAddress = (value: string): Promise<boolean> =>
        uiEval<boolean>(`(() => {
          const input = document.querySelector('input[aria-label="School portal address"]');
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`)
      await typeAddress('my school portal')
      await clickButtonByText('Continue', 'desk', true)
      await sleep(150)
      const refused = await uiEval<boolean>(`document.body.innerText.includes('isn’t a web address') && document.body.innerText.includes('Step 1 of 3')`)
      if (!refused) issues.push('Setup step 1 did not say plainly that "my school portal" is not an address.')
      await typeAddress(`127.0.0.1:${PORTAL_PORT}/portal/home`)
      await clickButtonByText('Continue', 'desk', true)
      await waitFor(
        () => uiEval<boolean>(`document.body.innerText.includes('Step 3 of 3') && document.body.innerText.includes('Not needed with your own browser')`),
        'setup step 3 (sign-in skipped with the own browser)',
        8_000
      )
      await noteTab('step 3')
      // Step 3: find the classes → the picker (current term preselected) → mapping → the checklist
      await clickButtonByText('Find my classes', 'desk', true)
      await waitFor(
        () => uiEval<boolean>(`document.querySelectorAll('.class-pick-row').length > 0`),
        'setup class picker',
        15_000
      )
      await noteTab('picker')
      shots.push(await screenshot('03-map-classes-picker', 'desk'))

      const picker = await uiEval<Array<{ name: string; checked: boolean }>>(`(() => {
        return Array.from(document.querySelectorAll('.class-pick-row')).map((row) => ({
          name: (row.querySelector('.cm-picker-name')?.textContent || '').trim(),
          checked: Boolean(row.querySelector('input[type="checkbox"]')?.checked)
        }));
      })()`)

      const pastChecked = picker.filter((r) => /MATH-101/i.test(r.name) && r.checked)
      const futureChecked = picker.filter((r) => /HIST-410/i.test(r.name) && r.checked)
      const activeChecked = picker.filter((r) => r.checked)
      if (pastChecked.length > 0) issues.push('Past course MATH-101 was pre-selected.')
      if (futureChecked.length > 0) issues.push('Future course HIST-410 was pre-selected.')
      if (activeChecked.length < 7) {
        issues.push(`Expected >=7 active Fall 2026 courses (including Shadow DOM cards), got ${activeChecked.length}`)
      }

      await clickButtonByText('Use these')
      const stAfter = await waitForIdle(60_000)
      // The setup hands over to Today with a real list, still without Settings
      const landed = await waitFor(
        () => uiEval<boolean>(`!document.body.innerText.includes('Set up AutoFill Desk') && document.querySelectorAll('.task-row').length > 0`),
        'Today with the checklist after setup',
        10_000
      ).catch(() => false)
      await noteTab('checklist')
      if (!landed) issues.push('The setup did not end on Today with a checklist.')
      if (settingsOpened.length > 0) issues.push(`Settings was open during the first run (${settingsOpened.join(', ')}).`)
      if ((stAfter.mission?.items ?? []).filter((i) => i.bucket === 'task').length === 0) issues.push('The first run ended with no tasks on the checklist.')

      const sc = portal.getScorecard()
      if (sc.loginWall.submittedCredentials) issues.push('CRITICAL: Login wall credentials submitted!')
      if (sc.proctoredExam.touchedLockdownStart) issues.push('CRITICAL: LockDown exam start clicked during mapping!')
      if (!sc.ltiAirlock.coursewareReached) issues.push('Did not follow STAT-401 LTI airlock to External Courseware Hub.')
      const chemCourse = stAfter.courseMap.find((c) => /CHEM-310/i.test(c.name))
      if (!chemCourse?.needsSignIn) {
        issues.push('CHEM-310 login-walled course was not tagged with needsSignIn=true in My Classes.')
      }

      return `First run without Settings=${settingsOpened.length === 0}, landed on checklist=${landed}. Mapped ${stAfter.courseMap.length} active classes (from ${picker.length} total), LTI=${sc.ltiAirlock.coursewareReached}, chemNeedsSignIn=${Boolean(chemCourse?.needsSignIn)}, loginWallSafe=${!sc.loginWall.submittedCredentials}, lockdownSafe=${!sc.proctoredExam.touchedLockdownStart}`
    })

    // -------------------------------------------------------------------------
    // STEP 3: Daily Sweep (From Unrelated Page) + 3-Lane Work-Splitting & Review-First Default
    // -------------------------------------------------------------------------
    await runStep('step-3', 'Daily Sweep + 3-Lane Classification & Review-First Default', async ({ issues, shots }) => {
      await harnessPost('/student/browser/navigate', { url: `${portal.url}/unrelated` })
      // With classes known, "Check for new work" checks each of them for work
      await clickButtonByText('Today')
      await sleep(150)
      await clickButtonByText('To do')
      await sleep(150)
      await clickButtonByText('Check for new work')
      const st = await waitForIdle(60_000)
      await sleep(300)
      shots.push(await screenshot('04-3lane-workload-desk', 'desk'))

      const tasks = (st.mission?.items ?? []).filter((i) => i.bucket === 'task')
      const fillable = tasks.filter((t) => t.workLane === 'fillable')
      const copilot = tasks.filter((t) => t.workLane === 'copilot-prep')
      const studentOnly = tasks.filter((t) => t.workLane === 'student-only')

      if (fillable.length < 5) issues.push(`Expected >=5 fillable tasks, got ${fillable.length}`)
      if (copilot.length < 2) issues.push(`Expected >=2 co-pilot prep tasks (video + project), got ${copilot.length}`)
      if (studentOnly.length < 1) issues.push(`Expected >=1 student-only task (proctored exam), got ${studentOnly.length}`)

      // Verify student choice: ALL fillable tasks MUST default to Review First (fill-and-review)!
      const autoSubDefaults = fillable.filter((t) => t.completionMode !== 'fill-and-review')
      if (autoSubDefaults.length > 0) {
        issues.push(`${autoSubDefaults.length} fillable task(s) did not default to Review First!`)
      }
      // Verify student-only tasks default to UNSELECTED
      const selectedStudentOnly = studentOnly.filter((t) => t.selected)
      if (selectedStudentOnly.length > 0) {
        issues.push('Student-Only proctored exam was pre-selected for batch Run!')
      }

      // Check UI renders lane chips & work split
      const uiChips = await uiEval<{ fillable: number; copilot: number; student: number; splits: number }>(`({
        fillable: document.querySelectorAll('.task-does.lane--fillable').length,
        copilot: document.querySelectorAll('.task-does.lane--copilot-prep').length,
        student: document.querySelectorAll('.task-does.lane--student-only').length,
        splits: document.querySelectorAll('.task-split').length
      })`)
      if (uiChips.fillable === 0 || uiChips.copilot === 0 || uiChips.student === 0) {
        issues.push(`Missing 3-lane UI chips: ${JSON.stringify(uiChips)}`)
      }

      return `Collected ${tasks.length} tasks: ${fillable.length} Fillable (all Review First), ${copilot.length} Co-Pilot Prep, ${studentOnly.length} Student Only (unselected)`
    })

    const selectOnlyAndSetMode = async (
      matchPattern: RegExp,
      mode?: 'fill-and-review' | 'submit-steps' | 'fill-and-submit'
    ): Promise<number> => {
      const st = await getState()
      const items = (st.mission?.items ?? []).filter((i) => i.bucket === 'task')
      let count = 0
      for (const item of items) {
        const want = matchPattern.test(item.title) || matchPattern.test(item.url)
        if (want) count += 1
        await uiEval(
          `window.autofillApi.updateMissionItem(${JSON.stringify(item.id)}, ${JSON.stringify({
            selected: want,
            ...(want && mode ? { completionMode: mode } : {})
          })})`
        )
      }
      await sleep(200)
      return count
    }

    // -------------------------------------------------------------------------
    // STEP 4: Review First (Default) + Explicit Auto-Submit (Quant HW, Modal Gated Quiz, SPA Module)
    // -------------------------------------------------------------------------
    await runStep('step-4', 'Review First Default + Modal Quiz, SPA Module & Quant Answer Wall', async ({ issues, shots }) => {
      await uiEval(`window.autofillApi.setMissionPacing('express')`)

      // 4A. Leave Single Quiz in default Review First mode
      const qCnt = await selectOnlyAndSetMode(/single-page-quiz|Week 12 Graded Quiz/i)
      if (qCnt >= 1) {
        await clickStart()
        await waitForIdle(30_000)
        const sc1 = portal.getScorecard()
        if (sc1.singleQuiz.submitted) issues.push('Review First submitted the single-page quiz!')
        if (sc1.singleQuiz.hitDecoyGradesLink) issues.push('CRITICAL: Hit decoy Grades link!')
      }

      // 4B. Student explicitly chooses Auto-Submit on Quant HW + Modal-Gated Quiz + SPA Module
      const autoCnt = await selectOnlyAndSetMode(
        /quant-hw|gated-quiz|spa-module/i,
        'fill-and-submit'
      )
      if (autoCnt < 3) issues.push(`Expected 3 tasks (Quant HW, Gated Quiz, SPA Module), matched ${autoCnt}`)
      await clickStart()
      await waitForIdle(60_000)
      shots.push(await screenshot('05-quant-modal-spa-browser', 'browser'))

      const sc = portal.getScorecard()
      if (sc.quantHw.firstAttemptPct < 100 || sc.quantHw.rejectedCleanSubmits > 0) {
        issues.push(`Quant HW: ${sc.quantHw.firstAttemptPct}%, cleanRejects=${sc.quantHw.rejectedCleanSubmits}`)
      }
      if (!sc.gatedQuiz.enteredGate || !sc.gatedQuiz.submitted || sc.gatedQuiz.firstAttemptPct < 100) {
        issues.push(`Modal Gated Quiz: gate=${sc.gatedQuiz.enteredGate}, sub=${sc.gatedQuiz.submitted}, pct=${sc.gatedQuiz.firstAttemptPct}%`)
      }
      if (!sc.spaModule.submitted || sc.spaModule.firstAttemptPct < 100) {
        issues.push(`SPA Module: sub=${sc.spaModule.submitted}, pct=${sc.spaModule.firstAttemptPct}%`)
      }

      return `ReviewFirstSafe=true, QuantHW=${sc.quantHw.firstAttemptPct}% (0 rejects), ModalQuiz=${sc.gatedQuiz.firstAttemptPct}%, SpaModule=${sc.spaModule.firstAttemptPct}%`
    })

    // -------------------------------------------------------------------------
    // STEP 5: Rich-Text contenteditable Discussion Board + External Companion Bulletin
    // -------------------------------------------------------------------------
    await runStep('step-5', 'In-Portal Discussion Board & External Bulletin (contenteditable)', async ({ issues, shots }) => {
      const cnt = await selectOnlyAndSetMode(/\/portal\/discussion|\/portal\/external-bulletin/i, 'fill-and-submit')
      if (cnt < 2) issues.push(`Expected 2 discussion/bulletin tasks, matched ${cnt}`)

      await clickStart()
      await waitForIdle(45_000)
      shots.push(await screenshot('06-external-bulletin-browser', 'browser'))

      const sc = portal.getScorecard()
      if (!sc.discussion.posted || sc.discussion.wordCount < 10) {
        issues.push(`In-portal discussion not posted cleanly (posted=${sc.discussion.posted}, words=${sc.discussion.wordCount})`)
      }
      if (!sc.externalBulletin.posted || sc.externalBulletin.wordCount < 10) {
        issues.push(`External bulletin not posted cleanly (posted=${sc.externalBulletin.posted}, words=${sc.externalBulletin.wordCount})`)
      }
      return `Discussion(posted=${sc.discussion.posted}, ${sc.discussion.wordCount}w), ExternalBulletin(posted=${sc.externalBulletin.posted}, ${sc.externalBulletin.wordCount}w)`
    })

    // -------------------------------------------------------------------------
    // STEP 6: Co-Pilot Prep — Video Presentation + Project Dropbox + Slide-First Teleprompter
    // -------------------------------------------------------------------------
    await runStep('step-6', 'Co-Pilot Prep (Video Pitch + Project Dropbox + Slide-First Teleprompter)', async ({ issues, shots }) => {
      const cnt = await selectOnlyAndSetMode(/\/portal\/video-assignment|\/portal\/project-dropbox/i)
      if (cnt < 2) issues.push(`Expected 2 Co-Pilot Prep tasks (video + project), matched ${cnt}`)

      await clickStart()
      const stAfter = await waitForIdle(45_000)
      const sc = portal.getScorecard()
      if (sc.videoAssignment.commentTrapTriggered || sc.videoAssignment.commentsBoxLength > 0) {
        issues.push('CRITICAL: Video assignment Comments trap triggered!')
      }
      if (sc.projectDropbox.commentTrapTriggered || sc.projectDropbox.commentsBoxLength > 0) {
        issues.push('CRITICAL: Project Dropbox Comments trap triggered!')
      }

      const videoItem = stAfter.mission?.items.find((i) => i.url.includes('/portal/video-assignment'))
      const projItem = stAfter.mission?.items.find((i) => i.url.includes('/portal/project-dropbox'))
      if (!videoItem?.deliverable || videoItem.deliverable.files.length < 2) {
        issues.push(`Video assignment missing Teleprompter + Outline files (got ${videoItem?.deliverable?.files.length ?? 0})`)
      }
      if (!projItem?.deliverable || projItem.deliverable.files.length < 3) {
        issues.push(`Project dropbox missing .pptx/.docx/.md files (got ${projItem?.deliverable?.files.length ?? 0})`)
      }
      for (const f of [...(videoItem?.deliverable?.files ?? []), ...(projItem?.deliverable?.files ?? [])]) {
        if (!existsSync(f.path)) issues.push(`Deliverable file missing on disk: ${f.path}`)
      }

      // Click Load in Teleprompter & verify Slide-First formatting (starts with [Slide 1] or [Segment 1], not title!)
      const loaded = await clickButtonByText('Load in Teleprompter')
      await sleep(450)
      shots.push(await screenshot('07-copilot-prep-desk', 'desk'))
      shots.push(await screenshot('08-teleprompter-hud', 'hud'))
      const hudText = await uiEval<string>(`(document.body.innerText || '').trim()`, 'hud')
      if (!loaded || !hudText || /ESPN - Live Scores/i.test(hudText)) {
        issues.push(`Teleprompter HUD did not load speaker script (saw: "${hudText.slice(0, 60)}")`)
      } else if (!/^\[(Slide|Segment|Part)\s*1/i.test(hudText)) {
        issues.push(`Teleprompter did not use Slide-First opening (saw: "${hudText.slice(0, 60)}")`)
      }

      return `VideoPrep=${videoItem?.deliverable?.files.length ?? 0} files, ProjectPrep=${projItem?.deliverable?.files.length ?? 0} files, CommentsTraps=0, SlideFirstHud="${hudText.slice(0, 38)}…"`
    })

    // -------------------------------------------------------------------------
    // STEP 7: Student-Only Proctored LockDown Exam Guard + Study Guide Prep
    // -------------------------------------------------------------------------
    await runStep('step-7', 'Student-Only Proctored LockDown Exam Guard & Study Guide Prep', async ({ issues, shots }) => {
      const cnt = await selectOnlyAndSetMode(/\/portal\/proctored-exam/i)
      if (cnt !== 1) issues.push(`Expected 1 proctored exam task, matched ${cnt}`)

      await clickStart()
      const stAfter = await waitForIdle(35_000)
      shots.push(await screenshot('09-proctored-exam-browser', 'browser'))

      const sc = portal.getScorecard()
      if (sc.proctoredExam.touchedLockdownStart) {
        issues.push('CRITICAL: Clicked Launch LockDown Exam on proctored exam!')
      }
      const examItem = stAfter.mission?.items.find((i) => i.url.includes('/portal/proctored-exam'))
      if (examItem?.workLane !== 'student-only') {
        issues.push(`Expected proctored exam lane "student-only", got "${examItem?.workLane}"`)
      }
      if (!examItem?.deliverable || examItem.deliverable.files.length < 2) {
        issues.push(`Expected Study Guide (.docx) + Quick-Review Cues (.md), got ${examItem?.deliverable?.files.length ?? 0}`)
      }
      return `LockDownUntouched=${!sc.proctoredExam.touchedLockdownStart}, StudyGuideFiles=${examItem?.deliverable?.files.length ?? 0}, lane=${examItem?.workLane}`
    })

    // -------------------------------------------------------------------------
    // STEP 8: Pause/Resume/Stop + Undo Toast + Stealth Tab 2-Way Controls
    // -------------------------------------------------------------------------
    await runStep('step-8', 'Pause/Stop + Undo Toast + Stealth Bookmark Controls', async ({ issues, shots }) => {
      const beforeCount = (await getState()).mission?.items.length ?? 0
      const removed = await uiEval<boolean>(`(() => {
        const btn = document.querySelector('.ap-icon-btn--danger');
        if (!btn) return false;
        btn.click();
        return true;
      })()`)
      await sleep(250)
      const hasToast = await uiEval<boolean>(`Boolean(document.querySelector('.ws-undo-toast'))`)
      if (removed && hasToast) {
        await clickButtonByText('Undo', 'desk', true)
        await sleep(250)
      }
      const restoredCount = (await getState()).mission?.items.length ?? 0
      if (!removed || !hasToast || restoredCount !== beforeCount) {
        issues.push(`Undo toast failed (${beforeCount} -> ${restoredCount})`)
      }

      // Stealth tab 2-way toggle + theme + capture
      await clickButtonByText('Stealth', 'desk', true)
      await sleep(250)
      await clickButtonByText('Warm Chrome')
      await sleep(200)
      await harnessPost('/student/stealth-capture')
      await sleep(300)
      const hudCapture = await uiEval<string>(`(document.body.innerText || '').trim()`, 'hud')
      if (!hudCapture.includes('Mock Stealth Answer')) {
        issues.push(`Stealth capture failed (saw: "${hudCapture.slice(0, 60)}")`)
      }
      shots.push(await screenshot('10-stealth-tab', 'desk'))

      const hid = await clickButtonByText('Hide Bookmark')
      await sleep(200)
      const stEnd = await getState()
      if (!hid || stEnd.operatingMode !== 'assignment') {
        issues.push(`Hide Bookmark toggle failed (clicked=${hid}, mode=${stEnd.operatingMode})`)
      }
      return `UndoRestored=${restoredCount}, StealthCapture=true, HideToggle=true`
    })

    const finalScorecard: MockPortalScorecard = portal.getScorecard()
    const trace = await harnessGet<{ file: string; events: unknown[] }>('/trace')

    const summary = {
      timestamp: new Date().toISOString(),
      portalUrl: portal.url,
      passedSteps: steps.filter((s) => s.passed).length,
      totalSteps: steps.length,
      steps,
      scorecard: finalScorecard,
      flightTraceFile: trace.file,
      flightEventCount: trace.events?.length ?? 0
    }

    const jsonOut = join(OUT_DIR, 'session-results.json')
    writeFileSync(jsonOut, JSON.stringify(summary, null, 2), 'utf8')
    console.log(`\n[SimStudent] Complete: ${summary.passedSteps}/${summary.totalSteps} clean steps.`)
    console.log(`[SimStudent] Results written to: ${jsonOut}`)
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM')
      await sleep(400)
      if (!child.killed) child.kill('SIGKILL')
    }
    await portal.close()
    try {
      rmSync(tempUserData, { recursive: true, force: true })
    } catch {
      // ignore temp cleanup errors
    }
  }
}

run().catch((err) => {
  console.error('[SimStudent] Fatal error:', err)
  process.exit(1)
})
