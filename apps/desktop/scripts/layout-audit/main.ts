/**
 * Layout audit (UI v3): the app's pages (Today, Homework with its side panel and Check page, Study, Courses with each course's plan,
 * session and guide inside it, Calendar, My Voice, Stealth, Settings) and the first-run setup, drawn in a hidden
 * Chromium window at each width a student's window can have, in Light, Dark and System (with the
 * computer set to dark, so System's own colours are measured), screen by screen, and measured
 * (page-checks.ts).
 * Run by `npm run audit:layout` (scripts/layout-audit/run.mjs builds the page first).
 *
 *   node scripts/layout-audit/run.mjs [--shots <folder>]
 *
 * Exit code 0 when no screen has a problem. With --shots a picture of every screen is saved.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme } from 'electron'
import { pageChecks, type LayoutProblem } from './page-checks'
import type { AuditVariant } from './fixture'

const WIDTHS = [720, 780, 860, 980, 1200]
/** system: the app follows the computer, which the audit sets to dark (Light is the light side) */
const THEMES = ['dark', 'light', 'system']
const HEIGHT = 820

/** open: the Homework row that names a task · see: words anywhere in the window (a pop-up too) · click: a page button by its words · nav: a tab · press: the first element a selector finds · type: words into the field a selector finds · expect: words that must be on the page */
type Step = { click: string } | { open: string } | { see: string } | { nav: string } | { press: string } | { expect: string } | { type: string; text: string }
interface Screen {
  name: string
  variant: AuditVariant
  steps: Step[]
}

const COURSES: Step = { nav: 'Courses' }
/** The Calendar inspector's heading for the day `n` days from today, as MissionCalendar writes it */
const dayHeading = (n: number): string => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + n).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}
// Practise on the Next test card opens the test's practice session; the plan is under All tests and quizzes
const TESTS: Step = { press: '.more-ways > summary' }
const PLAN: Step[] = [COURSES, TESTS, { click: 'Midterm exam 2' }]
const SESSION: Step[] = [COURSES, { click: 'Practise' }, { click: 'Start session' }]
/** Study's Practise button, then the first question */
const PRACTICE: Step[] = [{ nav: 'Study' }, { click: 'Practise · about' }, { expect: 'Check' }]
/** Both right answers, so the third question (a written one) is up */
const TO_WRITTEN: Step[] = [...PRACTICE, { press: '.practice-choice:nth-child(2)' }, { click: 'Check' }, { click: 'Continue' }, { type: '.practice-number', text: '-1.22' }, { click: 'Check' }, { click: 'Continue' }, { expect: 'In your own words' }]
const SCREENS: Screen[] = [
  // Today: greeting, Up next (a finished task waiting for a check comes first), Homework, Study, goal and streak, announcements
  { name: 'home', variant: 'full', steps: [{ expect: 'Up next' }, { expect: 'Problem Set 6' }, { expect: 'Daily goal' }, { expect: 'Announcements' }] },
  { name: 'home-nothing-due', variant: 'empty', steps: [{ expect: 'Up next' }] },
  { name: 'home-running', variant: 'running', steps: [{ expect: 'Up next' }] },
  // Homework: tabs To do, Ready to check and Done, with rows grouped by when they are due
  { name: 'homework', variant: 'full', steps: [{ nav: 'Homework' }, { expect: 'Problem Set 5' }, { expect: 'Overdue' }, { expect: 'Start all' }] },
  { name: 'homework-ready', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Ready to check' }, { expect: 'Problem Set 6' }] },
  { name: 'homework-done', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Done' }, { expect: 'Problem Set 4' }] },
  { name: 'homework-nothing-due', variant: 'empty', steps: [{ nav: 'Homework' }] },
  // A row opens its side panel: three steps, the choice of how far the app goes, the course's notes
  { name: 'homework-panel', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Problem Set 5' }, { expect: 'How far the app goes' }, { expect: 'Review first' }, { expect: 'Open on the portal' }, { expect: 'Mark done' }] },
  { name: 'homework-panel-more-ways', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Problem Set 5' }, { press: '.side-panel .more-ways > summary' }, { expect: 'Prepare only' }, { expect: 'Step by step' }] },
  { name: 'homework-panel-quiz', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Chapter 7 graded quiz' }, { expect: 'graded' }, { expect: 'AI' }, { press: '.side-panel .panel-main' }] },
  { name: 'homework-panel-submit', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Lab 6 pre-lab quiz' }, { expect: 'Submit for me' }] },
  { name: 'homework-submit-asks', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Lab 6 pre-lab quiz' }, { press: '.side-panel .panel-main' }, { see: 'Lab 6 pre-lab quiz' }, { see: 'Cancel' }] },
  { name: 'homework-start-all-asks', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Start all' }, { see: 'Lab 6 pre-lab quiz' }] },
  { name: 'homework-panel-running', variant: 'running', steps: [{ nav: 'Homework' }, { open: 'Problem Set 5' }, { expect: 'Question 3' }] },
  // The Check page: every answer, unsure ones first, and what the app did
  { name: 'homework-check', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Ready to check' }, { press: '.hw-row-btn[aria-label^="Check"]' }, { expect: 'Not sure' }, { expect: 'Open the portal to hand it in' }, { expect: 'I handed it in' }, { expect: 'What the app did' }, { expect: 'Course material the app was given' }, { expect: 'Elastic, because' }, { expect: 'Copy the text' }, { expect: 'Do it again' }, { expect: 'You chose' }] },
  // Do it again on a Submit for me task asks once, on the Check page itself
  { name: 'homework-check-redo-asks', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Ready to check' }, { press: '.hw-row-btn[aria-label^="Check"]' }, { click: 'Do it again' }, { see: 'Cancel' }] },
  // Nothing they could do before is lost: a finished task can be reopened or run again, a task says why it stopped, Check works while another task runs
  { name: 'homework-check-done', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Done' }, { press: '.hw-row-btn[aria-label^="Check"]' }, { expect: 'Marked done' }, { expect: 'Reopen' }, { expect: 'Do it again' }] },
  { name: 'homework-panel-done', variant: 'full', steps: [{ nav: 'Homework' }, { click: 'Done' }, { open: 'Problem Set 4' }, { expect: 'Reopen' }, { expect: 'Do it again' }] },
  { name: 'homework-panel-flagged', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Discussion post 3' }, { expect: 'asked for a login code' }] },
  { name: 'homework-panel-closed-page', variant: 'full', steps: [{ nav: 'Homework' }, { open: 'Quiz 3 work upload' }, { expect: 'Couldn’t open this assignment' }] },
  { name: 'homework-running-check', variant: 'running', steps: [{ nav: 'Homework' }, { click: 'Ready to check' }, { press: '.hw-row-btn[aria-label^="Check"]' }, { expect: 'What the app did' }] },
  { name: 'home-check', variant: 'full', steps: [{ press: '.up-next-btn' }, { expect: 'What the app did' }] },
  // Study: chips per test, readiness, units, today's plan, grades, outside sources; then each practice state
  { name: 'study', variant: 'full', steps: [{ nav: 'Study' }, { expect: 'Ready for' }, { expect: 'Full practice test' }, { expect: 'From your grades' }, { expect: 'Outside source' }] },
  { name: 'study-unit-open', variant: 'full', steps: [{ nav: 'Study' }, { press: '.study-unit-head' }, { expect: 'Practise this unit' }, { expect: 'Shaky' }] },
  { name: 'study-empty', variant: 'empty', steps: [{ nav: 'Study' }, { expect: 'Nothing to study for yet' }] },
  { name: 'study-not-read', variant: 'unread', steps: [{ nav: 'Study' }, { expect: 'Nothing to practise from yet' }] },
  { name: 'study-guide', variant: 'full', steps: [{ nav: 'Study' }, { click: 'Cheat sheet' }, { expect: 'Back to Study' }] },
  { name: 'practice-start', variant: 'full', steps: PRACTICE },
  { name: 'practice-wrong', variant: 'full', steps: [...PRACTICE, { press: '.practice-choice' }, { click: 'Check' }, { expect: 'Not quite' }, { expect: 'From Unit 2 slides' }] },
  { name: 'practice-right', variant: 'full', steps: [...PRACTICE, { press: '.practice-choice:nth-child(2)' }, { click: 'Check' }, { expect: 'Right' }] },
  { name: 'practice-follow-up', variant: 'full', steps: [...PRACTICE, { press: '.practice-choice' }, { click: 'Check' }, { click: 'Continue' }, { expect: 'Demand is elastic and the price rises' }] },
  { name: 'practice-number', variant: 'full', steps: [...PRACTICE, { press: '.practice-choice:nth-child(2)' }, { click: 'Check' }, { click: 'Continue' }, { expect: 'midpoint elasticity' }, { type: '.practice-number', text: '-1.22' }, { click: 'Check' }, { expect: 'Right' }] },
  { name: 'practice-written', variant: 'full', steps: [...TO_WRITTEN, { type: '.practice-written', text: 'Revenue falls because quantity drops by a bigger share than the price went up.' }, { click: 'Check' }, { expect: 'Checked against the course' }] },
  { name: 'practice-end', variant: 'full', steps: [...TO_WRITTEN, { type: '.practice-written', text: 'Revenue falls.' }, { click: 'Check' }, { click: 'Continue' }, { press: '.practice-choice' }, { click: 'Check' }, { click: 'See results' }, { expect: 'Next review' }, { expect: '12 day streak' }] },
  // A course: its header and tabs, units by week, the next test with Practise, the AI rule; then Grades and feedback
  { name: 'courses', variant: 'full', steps: [COURSES, { expect: 'Units by week' }, { expect: 'Next test' }, { expect: 'What the course says about AI' }] },
  { name: 'courses-grades', variant: 'full', steps: [COURSES, { click: 'Grades and feedback' }, { expect: 'Used in your practice' }, { expect: 'Your graph labels are clear' }] },
  { name: 'courses-more', variant: 'full', steps: [COURSES, TESTS, { press: '.more-ways:nth-child(2) > summary' }] },
  { name: 'courses-add-exam', variant: 'full', steps: [COURSES, TESTS, { click: 'Add a test' }] },
  { name: 'courses-unread', variant: 'unread', steps: [COURSES, { expect: 'No files read yet' }] },
  { name: 'courses-classes', variant: 'full', steps: [COURSES, { click: 'Your classes' }, { expect: 'Find my classes again' }] },
  { name: 'courses-empty', variant: 'empty', steps: [COURSES] },
  { name: 'calendar', variant: 'full', steps: [{ nav: 'Calendar' }, { expect: 'Problem Set 5' }] },
  { name: 'calendar-week', variant: 'full', steps: [{ nav: 'Calendar' }, { click: 'Week' }, { expect: 'Practice' }, { expect: 'Problem Set 5' }] },
  // A pill opens what it is: practice opens its session, homework the Homework page (month and week)
  { name: 'calendar-pill-practice', variant: 'full', steps: [{ nav: 'Calendar' }, { press: '.cal-pill--practice' }, { expect: 'Ready for' }] },
  { name: 'calendar-week-pill-practice', variant: 'full', steps: [{ nav: 'Calendar' }, { click: 'Week' }, { press: '.cal-pill--practice' }, { expect: 'Ready for' }] },
  { name: 'calendar-pill-homework', variant: 'full', steps: [{ nav: 'Calendar' }, { press: '.cal-pill--homework' }, { expect: 'Homework' }] },
  // Start on a study block in the Selected Day Inspector opens its session too
  { name: 'calendar-study-start', variant: 'full', steps: [{ nav: 'Calendar' }, { press: '.cal-inspector .study-start' }, { expect: 'Ready for' }] },
  { name: 'plan', variant: 'full', steps: PLAN },
  { name: 'session-start', variant: 'full', steps: [COURSES, { click: 'Practise' }] },
  { name: 'session-read-card', variant: 'full', steps: SESSION },
  { name: 'session-example-card', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }] },
  { name: 'session-question', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }] },
  { name: 'session-answer', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }, { click: 'Show answer' }] },
  { name: 'session-done', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }, { click: 'Show answer' }, { click: 'Knew it' }, { click: 'Show answer' }, { click: 'Knew it' }, { click: 'Makes sense' }, { click: 'Show answer' }, { click: 'Knew it' }] },
  { name: 'guide', variant: 'full', steps: [COURSES, { click: 'Study guide' }, { click: 'Save one-page cheat sheet' }] },
  { name: 'guide-note-form', variant: 'full', steps: [COURSES, { click: 'Study guide' }, { click: 'Add a note' }] },
  { name: 'course-not-read', variant: 'unread', steps: [COURSES, { click: 'Practise' }] },
  { name: 'voice', variant: 'full', steps: [{ nav: 'My Voice' }, { expect: 'Quick prompts' }, { expect: 'Notes for every class' }] },
  { name: 'stealth', variant: 'full', steps: [{ nav: 'Stealth' }, { expect: 'Live Preview' }, { expect: 'Quick Controls' }] },
  { name: 'settings', variant: 'full', steps: [{ nav: 'Settings' }, { expect: 'New homework starts on' }, { expect: 'Notifications & privacy' }] },
  { name: 'settings-help', variant: 'full', steps: [{ nav: 'Settings' }, { expect: 'Updates & help' }, { expect: 'Version 1.1.0 is out.' }, { click: 'Make a report' }, { expect: 'Save as file' }] },
  { name: 'settings-advanced', variant: 'full', steps: [{ nav: 'Settings' }, { press: '.advanced-toggle' }, { expect: 'AI key' }, { expect: 'Ways around your portal' }] },
  // AutoFill Desk's own browser, signed out: Sign in is the main action (Reconnect once signed in)
  { name: 'settings-signed-out', variant: 'signed-out', steps: [{ nav: 'Settings' }, { expect: 'Sign in to your school' }] },
  { name: 'first-run', variant: 'first-run', steps: [{ expect: 'Set up AutoFill Desk' }] },
  // The AI step, then a student who skips it: one sentence and one button
  { name: 'first-run-ai', variant: 'first-run-ai', steps: [{ expect: 'Step 3 of 4' }, { expect: 'free' }, { expect: 'Open the free key page' }] },
  { name: 'first-run-ai-skipped', variant: 'first-run-ai', steps: [{ click: 'Skip for now' }, { expect: 'Connect the AI first' }] }
]

const navScript = (label: string): string => `(() => {
  const hit = [...document.querySelectorAll('.dash-nav-item')].find((b) => (b.textContent || '').trim().startsWith(${JSON.stringify(label)}))
  if (!hit) return false
  hit.click()
  return true
})()`

const pressScript = (selector: string): string => `(() => {
  const hit = document.querySelector(${JSON.stringify(selector)})
  if (!hit || hit.disabled) return false
  hit.click()
  return true
})()`

/** Sets a field's value the way a keystroke would, so React sees it. */
const typeScript = (selector: string, text: string): string => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return false
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)})
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`

const expectScript = (words: string): string => `(document.querySelector('.dash-content')?.textContent || '').includes(${JSON.stringify(words)})`

const openScript = (title: string): string => `(() => {
  const hit = [...document.querySelectorAll('.hw-row-main')].find((b) => (b.textContent || '').includes(${JSON.stringify(title)}))
  if (!hit) return false
  hit.click()
  return true
})()`

const seeScript = (words: string): string => `(document.body.textContent || '').includes(${JSON.stringify(words)})`

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Clicks the first button whose words start with `label`, or the exam card that names it. */
const clickScript = (label: string): string => `(() => {
  const want = ${JSON.stringify(label)}
  const buttons = [...document.querySelectorAll('.dash-page button')]
  let hit = buttons.find((b) => (b.textContent || '').trim().startsWith(want) && !b.disabled)
  if (!hit) {
    const card = [...document.querySelectorAll('.study-exam')].find((c) => (c.textContent || '').includes(want))
    hit = card ? card.querySelector('button') : null
  }
  if (!hit) return false
  hit.click()
  return true
})()`

async function audit(): Promise<number> {
  const shotsAt = process.argv.indexOf('--shots')
  const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : ''
  // --only <name>: the screens whose name starts with it, at 1200px and in Light, while iterating
  const onlyAt = process.argv.indexOf('--only')
  const only = onlyAt > 0 ? process.argv[onlyAt + 1] : ''
  if (shots) mkdirSync(shots, { recursive: true })
  const win = new BrowserWindow({ show: false, width: 1200, height: HEIGHT, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: false } })
  if (only) win.webContents.on('console-message', (_e, level, message) => level >= 2 && console.log(`    page error: ${message.slice(0, 300)}`))
  await win.loadFile(join(__dirname, 'study.html'))
  const run = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script, true) as Promise<T>
  const failures: Array<{ where: string; problems: LayoutProblem[] }> = []
  let drawn = 0
  for (const theme of only ? ['light'] : THEMES) {
    nativeTheme.themeSource = theme === 'system' ? 'dark' : 'system'
    for (const width of only ? [1200] : WIDTHS) {
      win.setContentSize(width, HEIGHT)
      await pause(60)
      for (const screen of SCREENS.filter((sc) => !only || sc.name.startsWith(only))) {
        const where = `${screen.name} · ${width}px · ${theme}`
        await run(`window.__audit.mount(${JSON.stringify(theme)}, ${JSON.stringify(screen.variant)})`)
        await pause(160)
        let lost = ''
        for (const step of screen.steps) {
          const ok =
            'click' in step ? await run<boolean>(clickScript(step.click))
            : 'open' in step ? await run<boolean>(openScript(step.open))
            : 'see' in step ? await run<boolean>(seeScript(step.see))
            : 'nav' in step ? await run<boolean>(navScript(step.nav))
            : 'press' in step ? await run<boolean>(pressScript(step.press))
            : 'type' in step ? await run<boolean>(typeScript(step.type, step.text))
            : await run<boolean>(expectScript(step.expect))
          if (!ok) {
            lost = 'click' in step ? `nothing to click for "${step.click}"` : 'open' in step ? `no row for "${step.open}"` : 'see' in step ? `"${step.see}" is not in the window` : 'nav' in step ? `no tab "${step.nav}"` : 'press' in step ? `nothing found at ${step.press}` : 'type' in step ? `no field at ${step.type}` : `"${step.expect}" is not on the page`
            break
          }
          await pause(90)
          if (process.env.AUDIT_TRACE) console.log(`    after ${JSON.stringify(step)}: ${await run<string>("(document.querySelector('.dash-content')?.textContent || '').slice(0, 120)")}`)
        }
        if (lost && only) console.log(`    page text: ${(await run<string>("(document.querySelector('.dash-content')?.textContent || document.body.textContent || '').replace(/\\s+/g, ' ').slice(0, 600)"))}`)
        if (lost) {
          failures.push({ where, problems: [{ check: 'overflow', what: 'walk', detail: lost }] })
          continue
        }
        const inner = await run<number>('window.innerWidth')
        const problems = await run<LayoutProblem[]>(`(${pageChecks.toString()})()`)
        if (inner !== width) problems.push({ check: 'overflow', what: 'window', detail: `asked for ${width}px, drawn at ${inner}px` })
        drawn++
        if (problems.length > 0) failures.push({ where, problems })
        if (shots) {
          // The whole page, not only what fits in the window
          const tall = await run<number>("Math.max(document.querySelector('.dash-content').scrollHeight + 40, 600)")
          win.setContentSize(width, Math.min(4000, tall))
          await pause(120)
          writeFileSync(join(shots, `${screen.name}-${width}-${theme}.png`), (await win.webContents.capturePage()).toPNG())
          win.setContentSize(width, HEIGHT)
          await pause(40)
        }
      }
    }
  }
  win.destroy()
  console.log(`Layout audit: ${drawn} screens drawn (${SCREENS.length} screens × ${WIDTHS.join('/')} px × ${THEMES.join('/')}; System drawn with the computer dark).`)
  if (failures.length === 0) {
    console.log('No overflow, no clipped text, no control too small or overlapping, every text readable against its background, one main button per screen, no row with more than 3 controls.')
    return 0
  }
  for (const f of failures) {
    console.log(`\n✗ ${f.where}`)
    for (const p of f.problems.slice(0, 8)) console.log(`    ${p.check}: ${p.what} — ${p.detail}`)
    if (f.problems.length > 8) console.log(`    … and ${f.problems.length - 8} more`)
  }
  console.log(`\n${failures.length} of ${drawn} screens have problems.`)
  return 1
}

// A window that is never shown still counts as open: closing it must not end the run early
app.on('window-all-closed', () => undefined)
app.dock?.hide() // macOS: a test run must never show a Dock icon or take focus
app
  .whenReady()
  .then(audit)
  .then(
    (code) => app.exit(code),
    (err) => {
      console.error(err)
      app.exit(2)
    }
  )
