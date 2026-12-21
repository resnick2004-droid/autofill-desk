/**
 * npm run tester:kit — one command that opens a fresh copy of the app on the practice school for a
 * tester, writes the one-page task sheet and the captain's per-tester form into the folder
 * "AutoFill tester sessions" in Documents, and serves the form so what the captain types is saved
 * there as files.
 *
 *   npm run tester:kit                            Canvas practice school
 *   npm run tester:kit -- --platform moodle       Moodle practice school
 *   npm run tester:kit -- --tester "Sam Lee"      a form named for that tester (default: Tester 1, 2, …)
 *
 * It starts the practice school's VM only when it is not running and stops it again when the kit
 * is closed (Ctrl+C); a VM that was already running is left alone. Every tester gets a profile of
 * their own, so nothing carries between sessions and nothing of the captain's own app is touched.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { launchApp, practiceSchool, repoRoot, schoolIsUp, signInPracticeStudent, Desk, sleep, type Platform } from '../rehearsal/harness'
import { emptyRecord, formHtml, recordMarkdown, safeName, taskSheetHtml, type TesterRecord } from './pages'

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const platform: Platform = arg('--platform') === 'moodle' ? 'moodle' : 'canvas'
const FOLDER = process.env.TESTER_SESSIONS_DIR || join(homedir(), 'Documents', 'AutoFill tester sessions')
const KIT_HOME = join(homedir(), 'Library', 'Application Support', 'AutoFill tester kit')
// A checking run (no window, no browser tab): the kit's wiring is proved without taking the screen
const QUIET = process.env.TESTER_KIT_QUIET === '1'
const PORT = Number(process.env.TESTER_KIT_HARNESS_PORT || 17983)
const FORM_PORT = Number(process.env.TESTER_KIT_FORM_PORT || 17984)

function sh(cmd: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' })
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() }
}

function nextTesterName(): string {
  const used = existsSync(FOLDER) ? readdirSync(FOLDER) : []
  let n = 1
  while (used.some((f) => f.startsWith(`Tester ${n} `) || f === `Tester ${n}.md`)) n++
  return `Tester ${n}`
}

async function main(): Promise<void> {
  const school = practiceSchool(platform)
  const bedDir = platform === 'canvas' ? join(homedir(), 'canvas-lms-testbed', 'canvas-lms') : join(homedir(), 'moodle-testbed')
  if (!existsSync(bedDir)) throw new Error(`The practice ${platform} is not installed on this computer yet (docs/live-testing.md, "${platform} test bed").`)

  let startedColima = false
  if (!(await schoolIsUp(school))) {
    if (!sh('colima', ['status']).ok) {
      console.log('Starting the practice school’s VM (colima)…')
      const started = sh('colima', ['start'])
      if (!started.ok) throw new Error(`colima did not start: ${started.out.slice(-300)}`)
      startedColima = true
    }
    console.log(`Starting the practice ${platform}…`)
    sh('docker-compose', ['up', '-d', ...(platform === 'canvas' ? ['web', 'jobs'] : [])], bedDir)
    for (let i = 0; i < 90 && !(await schoolIsUp(school)); i++) await sleep(2000)
    if (!(await schoolIsUp(school))) throw new Error(`The practice ${platform} did not answer after 3 minutes.`)
  }

  if (!existsSync(join(repoRoot, 'apps/desktop/out/main/index.js'))) {
    console.log('Building the app (first time only)…')
    const b = sh('npm', ['run', 'build:desktop'], repoRoot)
    if (!b.ok) throw new Error(`The app did not build: ${b.out.slice(-400)}`)
  }

  mkdirSync(FOLDER, { recursive: true })
  const tester = safeName(arg('--tester') || nextTesterName())
  const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  writeFileSync(join(FOLDER, 'Task sheet.html'), taskSheetHtml())
  const savedPath = join(FOLDER, `${tester}.json`)
  if (!existsSync(savedPath)) writeFileSync(savedPath, JSON.stringify(emptyRecord(tester, date), null, 1))

  const form = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/record') {
      res.setHeader('Content-Type', 'application/json')
      return void res.end(readFileSync(savedPath))
    }
    if (req.method === 'POST' && req.url === '/save') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        try {
          const rec = JSON.parse(Buffer.concat(chunks).toString('utf8')) as TesterRecord
          rec.tester = tester
          writeFileSync(savedPath, JSON.stringify(rec, null, 1))
          writeFileSync(join(FOLDER, `${tester}.md`), recordMarkdown(rec))
          res.statusCode = 200
        } catch {
          res.statusCode = 400
        }
        res.end('ok')
      })
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(formHtml(tester, date))
  })
  await new Promise<void>((r) => form.listen(FORM_PORT, '127.0.0.1', r))

  const profile = join(KIT_HOME, `${tester}-${Date.now()}`)
  const app = await launchApp({ profile, port: PORT, school, extraEnv: { AUTOFILL_HIDDEN: QUIET ? '1' : '0' } })
  await sleep(1500)
  await signInPracticeStudent(new Desk(PORT), school)

  let closing = false
  const close = async (): Promise<void> => {
    if (closing) return
    closing = true
    console.log('\nClosing the kit…')
    form.close()
    await app.stop()
    if (startedColima) {
      sh('docker-compose', ['stop'], bedDir)
      sh('colima', ['stop'])
      console.log('Stopped the practice school’s VM.')
    }
    process.exit(0)
  }
  process.on('SIGINT', () => void close())
  process.on('SIGTERM', () => void close())
  app.child.on('exit', () => void close())

  if (!QUIET) {
    sh('open', [join(FOLDER, 'Task sheet.html')])
    sh('open', [`http://127.0.0.1:${FORM_PORT}/`])
  }
  console.log(`\nTester kit ready for ${tester} (practice ${platform}).`)
  console.log(`  Task sheet and saved forms: ${FOLDER}`)
  console.log('  The app is open, signed in to the practice school as an invented student.')
  console.log('  Press Ctrl+C here when the session is over.')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
