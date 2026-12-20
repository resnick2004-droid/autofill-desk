import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

/**
 * How bright (0–255) a saved desk picture is 4 CSS px inside the window's bottom-left corner. The
 * desk page decodes the file, so this reads the picture as it was saved, not the live page.
 */
async function cornerBrightness(picturePath: string): Promise<number> {
  const png = readFileSync(picturePath).toString('base64')
  return uiEval<number>(
    `(async () => {
      const img = new Image();
      img.src = 'data:image/png;base64,${png}';
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      const scale = img.naturalWidth / window.innerWidth;
      const d = g.getImageData(Math.round(4 * scale), img.naturalHeight - 1 - Math.round(4 * scale), 1, 1).data;
      return 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
    })()`,
    'desk'
  )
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

/** A side-menu page, by its label (a page's own buttons may carry the same word, such as a page's own "Today" button). */
async function openTab(label: 'Today' | 'Homework' | 'Study' | 'Courses' | 'Calendar' | 'My Voice' | 'Stealth' | 'Settings'): Promise<boolean> {
  return uiEval<boolean>(
    `(() => {
      const item = Array.from(document.querySelectorAll('.dash-nav-item')).find(
        (b) => (b.querySelector(':scope > span:not(.dash-nav-icon):not(.dash-badge)')?.textContent || '').trim() === ${JSON.stringify(label)}
      );
      if (!item) return false;
      item.click();
      return true;
    })()`,
    'desk'
  )
}

/** The Submit for me confirmation (ModeConfirm): the one dialog that lists the tasks it will submit. */
const SUBMIT_CONFIRM = `document.querySelector('.mode-confirm-list')?.closest('[role="alertdialog"]')`

/** Back from a Check page to the list, when one is open (a run started from it leaves it open) */
async function leaveCheck(): Promise<void> {
  if (await clickButtonByText('← Homework', 'desk')) await sleep(200)
}

/** Homework's "Start all · N": the one start for every task the page can hand to the app together. */
async function clickStart(): Promise<boolean> {
  await openTab('Homework')
  await sleep(200)
  await leaveCheck()
  await showView('To do')
  await sleep(200)
  return uiEval<boolean>(
    `(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(
        (b) => !b.disabled && /^start all · \\d+$/i.test((b.textContent || '').replace(/\\s+/g, ' ').trim())
      );
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
    'desk'
  )
}

/** One of Homework's three tabs (To do · Ready to check · Done), by its words */
async function showView(label: 'To do' | 'Ready to check' | 'Done'): Promise<boolean> {
  return uiEval<boolean>(
    `(() => {
      const tab = Array.from(document.querySelectorAll('.seg-btn')).find((b) => (b.firstChild?.textContent || '').trim() === ${JSON.stringify(label)});
      if (!tab) return false;
      tab.click();
      return true;
    })()`,
    'desk'
  )
}

/** A row's own quiet button on the open tab, by the word it carries (Start, Check or Practice) */
async function rowButton(title: string, word: 'Start' | 'Check'): Promise<boolean> {
  return uiEval<boolean>(
    `(() => {
      const row = Array.from(document.querySelectorAll('.hw-row')).find((r) => (r.querySelector('.hw-title')?.textContent || '').trim() === ${JSON.stringify(title)});
      const btn = row && row.querySelector('button.hw-row-btn');
      if (!btn || btn.disabled || (btn.textContent || '').trim() !== ${JSON.stringify(word)}) return false;
      btn.click();
      return true;
    })()`,
    'desk'
  )
}

/** One task's own Start on its row: how a single task starts (a finished task has none on To do). */
async function startRow(title: string): Promise<boolean> {
  await openTab('Homework')
  await sleep(200)
  await leaveCheck()
  await showView('To do')
  await sleep(200)
  return rowButton(title, 'Start')
}

/** Opens a finished task's Check page from whichever tab holds it */
async function openCheck(title: string): Promise<boolean> {
  await openTab('Homework')
  await sleep(200)
  await leaveCheck()
  for (const view of ['Ready to check', 'Done'] as const) {
    await showView(view)
    await sleep(200)
    if (await rowButton(title, 'Check')) return true
  }
  return false
}

/** A finished task's own "Do it again" on its Check page: the one way to redo finished work. */
async function clickRedo(title: string): Promise<boolean> {
  if (!(await openCheck(title))) return false
  return clickButtonByText('Do it again', 'desk', true)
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
  // The electron package records its program's path; node_modules/.bin/electron is a .cmd file on
  // Windows, which Node cannot start without a shell
  const electronDir = resolve(process.cwd(), 'node_modules/electron')
  const electronBin = join(electronDir, 'dist', readFileSync(join(electronDir, 'path.txt'), 'utf8').trim())
  const appDir = resolve(process.cwd(), 'apps/desktop')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.MOCK_SOLVER = '1'
  env.MOCK_BROWSER = '1'
  env.DEV_HARNESS = '1'
  env.DEV_HARNESS_PORT = String(HARNESS_PORT)
  env.AUTOFILL_DEV_USER_DATA = userDataDir
  // Files the mock tasks make go to a throwaway folder, never the student's Documents
  // (portal/deliver/deliverables-root.ts); removed with the rest of the temp profile.
  env.AUTOFILL_DELIVERABLES_DIR = join(userDataDir, 'deliverables')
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
      // A fresh profile has no AI key and opens the first-run setup at its first of four steps; the
      // AI is connected inside the setup (step 2 below), never through Settings
      const st = await getState()
      if (st.apiKey.source !== 'none') issues.push('A fresh profile already had an AI key.')
      const onSetup = await uiEval<boolean>(`document.body.innerText.includes('Set up AutoFill Desk') && document.body.innerText.includes('Step 1 of 4')`)
      if (!onSetup) issues.push('A fresh profile did not open the first-run setup at step 1 of 4.')
      const jargon = await uiEval<boolean>(`/engine/i.test(document.body.innerText)`)
      if (jargon) issues.push('The first screen still says "engine".')
      shots.push(await screenshot('01-desk-ready', 'desk'))
      return `Fresh profile: no key, setup at step 1 of 4`
    })

    // -------------------------------------------------------------------------
    // STEP 2: Map My Classes (Shadow DOM Cards + Term Tabs + LTI Airlock + SSO Wall)
    // -------------------------------------------------------------------------
    await runStep('step-2', 'First-run setup → Map My Classes (Realistic LMS + Shadow DOM + LTI + SSO)', async ({ issues, shots }) => {
      await harnessPost('/student/browser/navigate', { url: `${portal.url}/portal/home` })
      await sleep(400)
      shots.push(await screenshot('02-lms-home-browser', 'browser'))

      // First run (plan C3): a fresh profile goes through the three-step setup in place of Today and
      // reaches a checklist without ever opening Settings (the AI is connected inside the setup). Step 2 offers the sign-in in the app's own browser (the default); this student
      // chooses their own browser there, so the open portal tab is the session.
      const onSettings = (): Promise<boolean> =>
        uiEval<boolean>(`(document.querySelector('.dash-nav-item[aria-current="page"]')?.textContent || '').trim().startsWith('Settings')`)
      const settingsOpened: string[] = []
      const noteTab = async (where: string): Promise<void> => {
        if (await onSettings()) settingsOpened.push(where)
      }
      const onSetup = await uiEval<boolean>(`document.body.innerText.includes('Set up AutoFill Desk') && document.body.innerText.includes('Step 1 of 4')`)
      if (!onSetup) issues.push('A fresh profile did not open the first-run setup at step 1 of 4.')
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
      const refused = await uiEval<boolean>(`document.body.innerText.includes('isn’t a web address') && document.body.innerText.includes('Step 1 of 4')`)
      if (!refused) issues.push('Setup step 1 did not say plainly that "my school portal" is not an address.')
      await typeAddress(`127.0.0.1:${PORTAL_PORT}/portal/home`)
      await clickButtonByText('Continue', 'desk', true)
      // A new install works in the app's own browser (roadmap A4): step 2 asks for the sign-in
      // there. This simulated student keeps their own browser, through the choice the step offers.
      await waitFor(
        () => uiEval<boolean>(`document.body.innerText.includes('Step 2 of 4') && document.body.innerText.includes('Sign in to your school')`),
        "setup step 2 (sign in, in the app's own browser by default)",
        8_000
      )
      shots.push(await screenshot('02a-setup-sign-in', 'desk'))
      await clickButtonByText('Use my own browser instead', 'desk', true)
      // Own browser skips the sign-in, so the AI step is next (step 3 of 4)
      await waitFor(
        () => uiEval<boolean>(`document.body.innerText.includes('Step 3 of 4') && document.body.innerText.includes('Not needed with your own browser')`),
        'setup step 3 (connect the AI; sign-in skipped with the own browser)',
        8_000
      )
      const pageText = (): Promise<string> => uiEval<string>(`document.body.innerText`)
      const aiText = await pageText()
      for (const [want, why] of [
        [/reads your school portal and writes your answers/, 'what the AI does'],
        [/free/i, 'that it is free'],
        [/10 to 20 homework tasks a day/, 'how many tasks a day a free key covers'],
        [/Open the free key page/, 'the button to the free key page']
      ] as const) {
        if (!want.test(aiText)) issues.push(`The AI step does not say ${why}.`)
      }
      if (/engine|gemini|groq|openrouter|openai|claude/i.test(aiText)) issues.push('The AI step uses engine or provider words.')
      shots.push(await screenshot('02a-setup-connect-ai', 'desk'))
      const typeKey = (value: string): Promise<boolean> =>
        uiEval<boolean>(`(() => {
          const input = document.querySelector('input[aria-label="Your free key"]');
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`)
      // Something that is not a key is refused plainly and nothing is saved
      await typeKey('not a key')
      await clickButtonByText('Test the key', 'desk', true)
      await waitFor(() => uiEval<boolean>(`document.body.innerText.includes('doesn’t look like a key')`), 'the plain refusal of a non-key', 8_000)
      if ((await getState()).apiKey.source !== 'none') issues.push('A value that is not a key was saved.')
      // Skipping: one plain message and one button, no key saved, no way to find classes yet
      await clickButtonByText('Skip for now', 'desk', true)
      await waitFor(
        () => uiEval<boolean>(`document.body.innerText.includes('Step 4 of 4') && document.body.innerText.includes('Connect the AI first')`),
        'the skip message at step 4',
        8_000
      )
      const skipped = await uiEval<{ buttons: string[]; engine: boolean }>(`(() => {
        const card = document.querySelector('.setup-main .setup-card');
        const labels = Array.from(card ? card.querySelectorAll('button') : []).map((b) => (b.textContent || '').replace(/\\s+/g, ' ').trim());
        return { buttons: labels, engine: /engine/i.test(document.body.innerText) };
      })()`)
      const mainButtons = skipped.buttons.filter((b) => b !== 'Back')
      if (mainButtons.length !== 1 || mainButtons[0] !== 'Connect the AI') issues.push(`The skip message does not carry exactly one button (found ${JSON.stringify(skipped.buttons)}).`)
      if (skipped.engine) issues.push('The skip message says "engine".')
      if ((await getState()).apiKey.source !== 'none') issues.push('Skipping the AI step saved a key.')
      shots.push(await screenshot('02a-setup-skipped-ai', 'desk'))
      // The one button returns to the AI step; the stand-in key is tested, kept, and the classes search starts
      await clickButtonByText('Connect the AI', 'desk', true)
      await waitFor(() => uiEval<boolean>(`document.body.innerText.includes('Step 3 of 4')`), 'back at the AI step', 8_000)
      await typeKey('AIza' + 'SyMockStudentDevKey0000000001')
      await clickButtonByText('Test the key', 'desk', true)
      await waitFor(
        () => uiEval<boolean>(`document.body.innerText.includes('Step 4 of 4')`),
        'step 4 after the key worked',
        10_000
      )
      const afterKey = await getState()
      if (afterKey.apiKey.source !== 'config') issues.push('The tested key did not save.')
      if (!(await uiEval<boolean>(`document.body.innerText.includes('It works. The AI answered')`))) issues.push('The step the student lands on does not say the key works.')
      if (!afterKey.listening) issues.push('Quick-Fill shortcut did not auto-enable.')
      await noteTab('step 3')
      // Step 4: the search for classes starts by itself once the key works; then the picker (current term preselected) → mapping → the checklist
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

      await clickButtonByText('Use th')
      const stAfter = await waitForIdle(60_000)
      // The setup hands over to a real list (a finished scan opens Homework), still without Settings
      const landed = await waitFor(
        () => uiEval<boolean>(`!document.body.innerText.includes('Set up AutoFill Desk') && document.querySelectorAll('.hw-row').length > 0`),
        'the checklist after setup',
        10_000
      ).catch(() => false)
      await noteTab('checklist')
      if (!landed) issues.push('The setup did not end on a checklist.')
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
    // STEP 2b: Settings speaks student words; the key and spare keys still work as built
    // -------------------------------------------------------------------------
    await runStep('step-2b', 'Settings AI section uses student words; spare keys still add and remove', async ({ issues, shots }) => {
      if (!(await openTab('Settings'))) issues.push('No Settings page in the side menu.')
      await sleep(250)
      await uiEval<boolean>(`(() => { const t = document.querySelector('.advanced-toggle'); if (!t) return false; if (t.getAttribute('aria-expanded') !== 'true') t.click(); return true })()`)
      await sleep(250)
      // The shortcuts section is the Stealth sidecar's and keeps its own words
      const words = await uiEval<string>(`(() => {
        const root = document.querySelector('.dash-content').cloneNode(true);
        root.querySelector('#settings-shortcuts')?.remove();
        return root.innerText || root.textContent || '';
      })()`)
      const jargon = words.match(/engine|failover|gemini|groq|openrouter|openai|claude|\bturbo\b|\bdeep\b/gi)
      if (jargon) issues.push(`Settings still uses engine or provider words: ${[...new Set(jargon.map((w) => w.toLowerCase()))].join(', ')}.`)
      if (!/AI key/.test(words) || !/Spare keys/.test(words)) issues.push('Settings does not show the AI key and spare keys rows.')
      shots.push(await screenshot('02b-settings-ai', 'desk'))
      const setValue = (label: string, value: string): Promise<boolean> =>
        uiEval<boolean>(`(() => {
          const input = document.querySelector('input[aria-label=${JSON.stringify(label)}]');
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`)
      if (!(await setValue('Add spare key', 'AIza' + 'SyMockSpareKey000000000000002'))) issues.push('No spare key box in Settings.')
      await clickButtonByText('Add key', 'desk', true)
      await sleep(400)
      if (((await getState()).backupApiKeys?.length ?? 0) !== 1) issues.push('The spare key was not added.')
      await clickButtonByText('Remove', 'desk', true)
      await sleep(400)
      if (((await getState()).backupApiKeys?.length ?? 0) !== 0) issues.push('The spare key was not removed.')
      await openTab('Today')
      return `Settings AI section free of engine and provider words=${!jargon}; spare key added and removed`
    })

    // -------------------------------------------------------------------------
    // STEP 3: Daily Sweep (From Unrelated Page) + 3-Lane Work-Splitting & Review-First Default
    // -------------------------------------------------------------------------
    await runStep('step-3', 'Daily Sweep + 3-Lane Classification & Review-First Default', async ({ issues, shots }) => {
      await harnessPost('/student/browser/navigate', { url: `${portal.url}/unrelated` })
      // With classes known, "Check for new work" (on Homework, the list's own page) checks each of them for work
      await openTab('Homework')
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

      // Verify student choice: ALL fillable tasks MUST default to Review first (fill-and-review)!
      const autoSubDefaults = fillable.filter((t) => t.completionMode !== 'fill-and-review')
      if (autoSubDefaults.length > 0) {
        issues.push(`${autoSubDefaults.length} fillable task(s) did not default to Review first!`)
      }
      // Verify student-only tasks default to UNSELECTED
      const selectedStudentOnly = studentOnly.filter((t) => t.selected)
      if (selectedStudentOnly.length > 0) {
        issues.push('Student-Only proctored exam was pre-selected for batch Run!')
      }

      // Each lane reads on its task's panel: the app starts it, prepares it, or leaves it to the student
      const laneMain = async (item: { title: string } | undefined): Promise<string> => {
        if (!item) return ''
        await uiEval<boolean>(`(() => {
          const row = Array.from(document.querySelectorAll('.hw-row')).find((r) => (r.querySelector('.hw-title')?.textContent || '').trim() === ${JSON.stringify(item.title)});
          const open = row && row.querySelector('button.hw-row-main');
          if (!open) return false;
          open.click();
          return true;
        })()`)
        await sleep(150)
        return uiEval<string>(`(document.querySelector('.panel-main')?.textContent || '').trim()`)
      }
      const laneWords = {
        fillable: await laneMain(fillable[0]),
        student: await laneMain(studentOnly[0])
      }
      if (laneWords.fillable !== 'Start' || laneWords.student !== 'Practice for this') {
        issues.push(`The panels do not tell the lanes apart: ${JSON.stringify(laneWords)}`)
      }

      return `Collected ${tasks.length} tasks: ${fillable.length} Fillable (all Review first), ${copilot.length} Co-Pilot Prep, ${studentOnly.length} Student Only (unselected)`
    })

    type Mode = 'prepare-only' | 'fill-and-review' | 'submit-steps' | 'fill-and-submit'
    // Homework's Start all hands over every task it can, so the others sit out as skipped and return after
    const parked: Array<{ id: string; status: string }> = []
    const selectOnlyAndSetMode = async (matchPattern: RegExp, mode?: Mode | ((title: string, url: string) => Mode)): Promise<number> => {
      for (const p of parked.splice(0)) await uiEval(`window.autofillApi.updateMissionItem(${JSON.stringify(p.id)}, { status: ${JSON.stringify(p.status)} })`)
      const st = await getState()
      const items = (st.mission?.items ?? []).filter((i) => i.bucket === 'task')
      let count = 0
      for (const item of items) {
        const want = matchPattern.test(item.title) || matchPattern.test(item.url)
        if (want) count += 1
        const m = typeof mode === 'function' ? mode(item.title, item.url) : mode
        const sitsOut = !want && (item.status === 'pending' || item.status === 'flagged' || item.status === 'error')
        if (sitsOut) parked.push({ id: item.id, status: item.status })
        await uiEval(
          `window.autofillApi.updateMissionItem(${JSON.stringify(item.id)}, ${JSON.stringify({
            selected: want,
            ...(sitsOut ? { status: 'skipped' } : {}),
            ...(want && m ? { completionMode: m } : {})
          })})`
        )
      }
      await sleep(200)
      return count
    }

    /** The text of a finished task's Check page: what the app did and what is left for the student */
    const rowText = async (title: string): Promise<string> => {
      // A task still waiting on the student (flagged) has no Check page: its side panel says the same
      if (!(await openCheck(title))) {
        await leaveCheck()
        await showView('To do')
        await sleep(200)
        await uiEval<boolean>(`(() => {
          const row = Array.from(document.querySelectorAll('.hw-row')).find((r) => (r.querySelector('.hw-title')?.textContent || '').trim() === ${JSON.stringify(title)});
          row?.querySelector('button.hw-row-main')?.click();
          return Boolean(row);
        })()`)
        await sleep(250)
        return uiEval<string>(`(document.querySelector('.home-side')?.textContent || '').replace(/\\s+/g, ' ')`)
      }
      await sleep(300)
      const text = await uiEval<string>(`(document.querySelector('.check-page')?.textContent || '').replace(/\\s+/g, ' ')`)
      await clickButtonByText('← Homework', 'desk')
      return text
    }

    /** What the page in the app's mock browser holds: answer controls given a value (reading sends nothing) */
    const browserAnswers = (): Promise<{ path: string; filled: number; controls: number }> =>
      uiEval<{ path: string; filled: number; controls: number }>(
        `(() => {
          const ctrls = Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea, select, [contenteditable="true"]'));
          // Changed from what the page itself set (a list always shows its first choice)
          const filled = ctrls.filter((c) => {
            if (c.matches('[contenteditable="true"]')) return (c.textContent || '').trim().length > 0;
            if (c.type === 'radio' || c.type === 'checkbox') return c.checked !== c.defaultChecked;
            if (c.tagName === 'SELECT') return c.selectedIndex !== Math.max(0, Array.from(c.options).findIndex((o) => o.defaultSelected));
            return String(c.value || '') !== String(c.defaultValue || '');
          }).length;
          return { path: location.pathname, filled, controls: ctrls.length };
        })()`,
        'browser'
      )

    // -------------------------------------------------------------------------
    // STEP 4: What each mode really does on fill-in work (plan B7). A test build never submits.
    // -------------------------------------------------------------------------
    await runStep('step-4', 'Modes on fill-in work: Review first, Prepare only, Submit for me (test build)', async ({ issues, shots }) => {
      await uiEval(`window.autofillApi.setMissionPacing('express')`)
      const quizRe = /single-page-quiz|Week 12 Graded Quiz/i
      const findQuiz = (st: AutoFillState): NonNullable<AutoFillState['mission']>['items'][number] | undefined =>
        st.mission?.items.find((i) => quizRe.test(i.title) || quizRe.test(i.url))

      // 4A. Review first: fills the page and sends nothing
      const qCnt = await selectOnlyAndSetMode(quizRe, 'fill-and-review')
      if (qCnt !== 1) issues.push(`Expected 1 single-page quiz, matched ${qCnt}`)
      const quiz = findQuiz(await getState())
      if (!quiz || !(await startRow(quiz.title))) issues.push('No Start on the quiz row')
      await sleep(200)
      if (await uiEval<boolean>(`Boolean(${SUBMIT_CONFIRM})`)) issues.push('Review first asked to confirm a submit')
      const stA = await waitForIdle(30_000)
      const scA = portal.getScorecard()
      const quizA = findQuiz(stA)
      const pageA = await browserAnswers()
      if (scA.singleQuiz.submitted || scA.singleQuiz.attemptsUsed > 0) issues.push('Review first: the portal recorded a quiz submission')
      if (scA.singleQuiz.hitDecoyGradesLink) issues.push('CRITICAL: Hit decoy Grades link!')
      if (quizA?.result?.ranAs !== 'fill-and-review' || !(quizA.result.filled > 0) || quizA.result.submitted) {
        issues.push(`Review first result: ${JSON.stringify(quizA?.result ?? null)}`)
      }
      if (quizA?.status !== 'ready-review') issues.push(`Review first status: ${quizA?.status}`)
      if (pageA.filled === 0) issues.push(`Review first: no answers on the page (${pageA.path}, ${pageA.controls} controls)`)
      const rowA = quizA ? await rowText(quizA.title) : ''
      if (!rowA.includes('Check the answers and press Submit on the page')) issues.push(`Review first Check page: "${rowA.slice(0, 160)}"`)
      // The Check page lists what the run filled, in the student's words (the record the run made)
      if (quizA && (await openCheck(quizA.title))) {
        await sleep(300)
        const listed = await uiEval<number>(`document.querySelectorAll('.check-answer').length`)
        if (listed === 0) issues.push('Review first: the Check page lists no answers')
        shots.push(await screenshot('05a-review-first-check-page', 'desk'))
        await clickButtonByText('← Homework', 'desk')
      }
      shots.push(await screenshot('05a-review-first-result', 'desk'))

      // 4B. Prepare only: the page is left as it was; the answers go to a file. The quiz is finished
      // (ready for review): Start leaves it out, and it runs again only from its own "Do it again".
      await harnessPost('/student/browser/navigate', { url: `${portal.url}/unrelated` })
      await selectOnlyAndSetMode(quizRe, 'prepare-only')
      // One meaning of "to do" everywhere: the header and the sidebar badge say the same number, and the
      // To do and Ready to check tabs split it
      await openTab('Homework')
      await sleep(200)
      await leaveCheck()
      await showView('To do')
      await sleep(200)
      const counts = await uiEval<{ header: string; todo: string; ready: string; badge: string }>(`(() => {
        const count = (label) => {
          const tab = Array.from(document.querySelectorAll('.seg-btn')).find((b) => (b.firstChild?.textContent || '').trim() === label);
          return (tab?.querySelector('.seg-count')?.textContent || '').trim();
        };
        return {
          header: (document.querySelector('.today-summary')?.textContent || '').trim(),
          todo: count('To do'),
          ready: count('Ready to check'),
          badge: (document.querySelector('.dash-badge')?.textContent || '').trim()
        };
      })()`)
      const headN = /^(\d+) to do/.exec(counts.header)?.[1] ?? ''
      if (!counts.badge || counts.badge !== headN || Number(counts.todo) + Number(counts.ready) !== Number(headN)) {
        issues.push(`To do counts disagree: header "${counts.header}", To do ${counts.todo}, Ready to check ${counts.ready}, badge ${counts.badge}`)
      }
      if (!/1 ready to check/.test(counts.header)) issues.push(`The header does not count the finished quiz apart: "${counts.header}"`)
      if (quizA && (await startRow(quizA.title))) issues.push('Start offered to redo a finished task')
      if (!quizA || !(await clickRedo(quizA.title))) issues.push('No "Do it again" on the finished quiz')
      const stB = await waitForIdle(30_000)
      const scB = portal.getScorecard()
      const quizB = findQuiz(stB)
      const pageB = await browserAnswers()
      const file = quizB?.deliverable?.files[0]?.path ?? ''
      const fileText = file && existsSync(file) ? readFileSync(file, 'utf8') : ''
      if (scB.singleQuiz.submitted || scB.singleQuiz.attemptsUsed > 0) issues.push('Prepare only: the portal recorded a quiz submission')
      if (quizB?.result?.ranAs !== 'prepare-only' || quizB.result.filled !== 0 || !(quizB.result.prepared > 0)) {
        issues.push(`Prepare only result: ${JSON.stringify(quizB?.result ?? null)}`)
      }
      if (!/quiz/i.test(pageB.path)) issues.push(`Prepare only: the browser is not on the quiz (${pageB.path})`)
      if (pageB.filled > 0) issues.push(`Prepare only touched the page: ${pageB.filled} answer control(s) hold a value`)
      if (fileText.trim().length < 20) issues.push(`Prepare only: no answers file (${file || 'none'})`)
      const rowB = quizB ? await rowText(quizB.title) : ''
      if (!rowB.includes('Copy the answers from the file')) issues.push(`Prepare only Check page: "${rowB.slice(0, 160)}"`)
      const pictureB = await screenshot('05b-prepare-only-result', 'desk')
      shots.push(pictureB)

      // 4C. Submit for me in a test build: asks once, runs as Review first, sends nothing, says so
      const autoRe = /quant-hw|gated-quiz|spa-module/i
      const autoCnt = await selectOnlyAndSetMode(autoRe, 'fill-and-submit')
      if (autoCnt !== 3) issues.push(`Expected 3 tasks (Quant HW, Gated Quiz, SPA Module), matched ${autoCnt}`)
      await clickStart()
      const confirmText = await waitFor(
        async () => (await uiEval<string>(`${SUBMIT_CONFIRM}?.textContent || ''`)) || null,
        'the Submit for me confirmation',
        5_000
      )
      if (!confirmText.includes('Submit these 3 tasks for you?')) issues.push(`Confirmation: "${confirmText.slice(0, 120)}"`)
      const pictureC = await screenshot('05c-submit-confirmation', 'desk')
      shots.push(pictureC)
      // A picture taken right after a click shows that click's result (this one once kept the list
      // without its dialog). The dialog's backdrop (.modal-scrim) covers the whole window and lets at
      // most 55% of the page through, so the corner is far darker than in the picture without it.
      const [plainCorner, dialogCorner] = [await cornerBrightness(pictureB), await cornerBrightness(pictureC)]
      if (!(dialogCorner < plainCorner * 0.8)) {
        issues.push(`The 05c picture does not show the confirmation (corner brightness ${Math.round(dialogCorner)}, ${Math.round(plainCorner)} without the dialog)`)
      }
      if (!(await clickButtonByText('Start and submit 3', 'desk', true))) issues.push('No "Start and submit 3" button')
      const stC = await waitForIdle(60_000)
      shots.push(await screenshot('05d-fill-and-submit-held-back', 'desk'))
      const scC = portal.getScorecard()
      if (scC.quantHw.totalSubmissions > 0) issues.push(`Quant HW: ${scC.quantHw.totalSubmissions} submission(s) in a test build`)
      if (scC.gatedQuiz.submitted || scC.gatedQuiz.attemptsUsed > 0) issues.push('Gated quiz: submitted in a test build')
      if (scC.spaModule.submitted) issues.push('SPA module: submitted in a test build')
      const autoItems = (stC.mission?.items ?? []).filter((i) => autoRe.test(i.title) || autoRe.test(i.url))
      for (const it of autoItems) {
        if (it.completionMode !== 'fill-and-submit') issues.push(`"${it.title}": the student's choice was not kept (${it.completionMode})`)
        if (it.result?.ranAs !== 'fill-and-review' || !it.result.heldBack || it.result.submitted) {
          issues.push(`"${it.title}": result ${JSON.stringify(it.result ?? null)}`)
        }
        const row = await rowText(it.title)
        if (!row.includes('You chose Submit for me') || !row.includes('nothing was sent')) {
          issues.push(`"${it.title}": the Check page does not say it ran as Review first (${it.status}: "${row.slice(0, 140)}")`)
        }
      }

      return `ReviewFirst(filled ${quizA?.result?.filled ?? 0} on the page, sent=${scA.singleQuiz.submitted}), PrepareOnly(page values=${pageB.filled}, file ${fileText.length} chars, prepared ${quizB?.result?.prepared ?? 0}), FillAndSubmit in a test build(ran as ${autoItems.map((i) => i.result?.ranAs).join('/')}, QuantHW submissions=${scC.quantHw.totalSubmissions}, gatedQuiz sent=${scC.gatedQuiz.submitted}, spa sent=${scC.spaModule.submitted})`
    })

    // -------------------------------------------------------------------------
    // STEP 5: Writing tasks (contenteditable discussion + outside bulletin): written, never posted
    // -------------------------------------------------------------------------
    await runStep('step-5', 'Discussion (Review first) & outside bulletin (Submit for me, test build): written, nothing posted', async ({ issues, shots }) => {
      const discRe = /\/portal\/discussion/i
      const cnt = await selectOnlyAndSetMode(/\/portal\/discussion|\/portal\/external-bulletin/i, (_t, url) =>
        discRe.test(url) ? 'fill-and-review' : 'fill-and-submit'
      )
      if (cnt < 2) issues.push(`Expected 2 discussion/bulletin tasks, matched ${cnt}`)
      await clickStart()
      await waitFor(async () => (await uiEval<boolean>(`Boolean(${SUBMIT_CONFIRM})`)) || null, 'the confirmation', 5_000)
      if (!(await clickButtonByText('Start and submit it', 'desk', true))) {
        issues.push(`No "Start and submit it" button (dialog: ${(await uiEval<string>(`${SUBMIT_CONFIRM}?.textContent || ''`)).slice(0, 200)})`)
      }
      const st = await waitForIdle(45_000)
      shots.push(await screenshot('06-writing-results-desk', 'desk'))

      const sc = portal.getScorecard()
      if (sc.discussion.posted) issues.push(`Review first posted the discussion (${sc.discussion.wordCount} words)`)
      if (sc.externalBulletin.posted) issues.push(`A test build posted the outside bulletin (${sc.externalBulletin.wordCount} words)`)
      const items = (st.mission?.items ?? []).filter((i) => /\/portal\/(discussion|external-bulletin)/i.test(i.url))
      for (const it of items) {
        const r = it.result
        if (!r) {
          issues.push(`"${it.title}": no result recorded (${it.status})`)
          continue
        }
        if (r.submitted) issues.push(`"${it.title}": the result says it was sent`)
        if (!r.draftStart || r.draftStart.length < 20) issues.push(`"${it.title}": no draft lines in its result`)
        const held = /external-bulletin/i.test(it.url)
        if (held && (!r.heldBack || r.ranAs !== 'fill-and-review')) issues.push(`"${it.title}": Submit for me not held to Review first`)
        if (!held && r.ranAs !== 'fill-and-review') issues.push(`"${it.title}": ran as ${r.ranAs}`)
        const row = await rowText(it.title)
        if (r.draftStart && !row.includes(r.draftStart.slice(0, 30))) issues.push(`"${it.title}": the Check page does not show the draft's first lines`)
      }
      return `Discussion(posted=${sc.discussion.posted}), ExternalBulletin(posted=${sc.externalBulletin.posted}); ${items
        .map((i) => `${i.title.slice(0, 28)}: ${i.status}, filled ${i.result?.filled ?? 0}, draft ${i.result?.draftStart?.length ?? 0} chars${i.result?.heldBack ? ', held to Review first' : ''}`)
        .join('; ')}`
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
      if (!videoItem || !(await openCheck(videoItem.title))) issues.push('No Check page for the video assignment')
      await sleep(300)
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

      const exam = (await getState()).mission?.items.find((i) => /\/portal\/proctored-exam/i.test(i.url))
      // Its row offers Practice, not Start: the exam itself is never run for the student, but the study
      // guide prep still starts through the same call the app makes
      if (!exam || (await startRow(exam.title))) issues.push('The proctored exam row offers Start')
      if (exam) await uiEval(`window.autofillApi.runMission({ itemIds: [${JSON.stringify(exam.id)}] })`)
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
      for (const p of parked.splice(0)) await uiEval(`window.autofillApi.updateMissionItem(${JSON.stringify(p.id)}, { status: ${JSON.stringify(p.status)} })`)
      const beforeCount = (await getState()).mission?.items.length ?? 0
      // Remove sits in a row's side panel, which the row opens
      await openTab('Homework')
      await sleep(200)
      await leaveCheck()
      await showView('To do')
      await sleep(200)
      await uiEval<boolean>(`document.querySelector('.hw-row button.hw-row-main')?.click() ?? false`)
      await sleep(250)
      const removed = await clickButtonByText('Remove from list', 'desk', true)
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
      await openTab('Stealth')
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
    // CI sets this so a step with friction fails the job; a developer run only reports it
    if (process.env.SIM_REQUIRE_CLEAN === '1' && summary.passedSteps !== summary.totalSteps) process.exitCode = 1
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
