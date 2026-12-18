/**
 * Study layout audit (PLAN.md S5): the Study tab drawn in a hidden Chromium window at each width
 * a student's window can have, light and dark, screen by screen, and measured (page-checks.ts).
 * Run by `npm run audit:layout` (scripts/layout-audit/run.mjs builds the page first).
 *
 *   node scripts/layout-audit/run.mjs [--shots <folder>]
 *
 * Exit code 0 when no screen has a problem. With --shots a picture of every screen is saved.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { pageChecks, type LayoutProblem } from './page-checks'

const WIDTHS = [720, 780, 860, 980, 1200]
const THEMES = ['dark', 'light']
const HEIGHT = 820

type Step = { click: string } | { fill: string; value: string } | { variant: 'full' | 'empty' | 'unread' }
interface Screen {
  name: string
  variant: 'full' | 'empty' | 'unread'
  steps: Step[]
}

const SESSION: Step[] = [{ click: 'Midterm exam 2' }, { click: 'Session' }, { click: 'Start session' }]
const SCREENS: Screen[] = [
  { name: 'overview', variant: 'full', steps: [] },
  { name: 'overview-add-exam', variant: 'full', steps: [{ click: 'Add an exam' }] },
  { name: 'overview-empty', variant: 'empty', steps: [] },
  { name: 'plan', variant: 'full', steps: [{ click: 'Midterm exam 2' }] },
  { name: 'session-start', variant: 'full', steps: [{ click: 'Midterm exam 2' }, { click: 'Session' }] },
  { name: 'session-read-card', variant: 'full', steps: SESSION },
  { name: 'session-example-card', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }] },
  { name: 'session-question', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }] },
  { name: 'session-answer', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }, { click: 'Show answer' }] },
  { name: 'session-two-views', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }, { click: 'Show answer' }, { click: 'Knew it' }, { click: 'Show answer' }, { click: 'Knew it' }] },
  { name: 'session-done', variant: 'full', steps: [...SESSION, { click: 'Makes sense' }, { click: 'Makes sense' }, { click: 'Show answer' }, { click: 'Knew it' }, { click: 'Show answer' }, { click: 'Knew it' }, { click: 'Makes sense' }, { click: 'Show answer' }, { click: 'Knew it' }] },
  { name: 'guide', variant: 'full', steps: [{ click: 'Midterm exam 2' }, { click: 'Guide & Cheat Sheet' }, { click: 'Save one-page cheat sheet' }] },
  { name: 'guide-note-form', variant: 'full', steps: [{ click: 'Midterm exam 2' }, { click: 'Guide & Cheat Sheet' }, { click: 'Add a note' }] },
  { name: 'course-not-read', variant: 'unread', steps: [{ click: 'Midterm exam 2' }, { click: 'Session' }] }
]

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
  if (shots) mkdirSync(shots, { recursive: true })
  const win = new BrowserWindow({ show: false, width: 1200, height: HEIGHT, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: false } })
  await win.loadFile(join(__dirname, 'study.html'))
  const run = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script, true) as Promise<T>
  const failures: Array<{ where: string; problems: LayoutProblem[] }> = []
  let drawn = 0
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      win.setContentSize(width, HEIGHT)
      await pause(60)
      for (const screen of SCREENS) {
        const where = `${screen.name} · ${width}px · ${theme}`
        await run(`window.__audit.mount(${JSON.stringify(theme)}, ${JSON.stringify(screen.variant)})`)
        await pause(80)
        let lost = ''
        for (const step of screen.steps) {
          if ('click' in step && !(await run<boolean>(clickScript(step.click)))) {
            lost = step.click
            break
          }
          await pause(60)
        }
        if (lost) {
          failures.push({ where, problems: [{ check: 'overflow', what: 'walk', detail: `nothing to click for "${lost}"` }] })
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
  console.log(`Study layout audit: ${drawn} screens drawn (${SCREENS.length} screens × ${WIDTHS.join('/')} px × ${THEMES.join('/')}).`)
  if (failures.length === 0) {
    console.log('No overflow, no clipped text, no control too small or overlapping, every text readable against its background.')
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
