/**
 * Shared by the first-week rehearsal and the tester kit: starts the built app on a profile of its
 * own against a practice school, and drives its windows through the dev harness (the same
 * /student/ui, /student/screenshot and sign-in routes scripts/simulate-student.ts uses).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export type Platform = 'canvas' | 'moodle'

export interface PracticeSchool {
  platform: Platform
  /** Where the student's classes are */
  homeUrl: string
  /** Address the harness opens to sign the invented student in (never a password) */
  sessionUrl: () => Promise<string>
}

export const repoRoot = process.cwd()

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export { sleep }

/**
 * The practice school's invented student. Canvas: the English-language one (the first Canvas
 * student reads Canvas in Arabic, a language check of its own, docs/live-testing.md). Moodle: its
 * first student. Both sign in through the test bed's own one-time session address.
 */
export function practiceSchool(platform: Platform): PracticeSchool {
  if (platform === 'canvas') {
    const dir = process.env.CANVAS_TESTBED_DIR || join(homedir(), 'canvas-lms-testbed')
    const base = 'http://localhost:3000'
    return {
      platform,
      homeUrl: `${base}/`,
      sessionUrl: async () => {
        const token = readFileSync(join(dir, 'student-token-en.txt'), 'utf8').trim()
        const res = await fetch(`${base}/login/session_token`, { headers: { Authorization: `Bearer ${token}` } })
        if (!res.ok) throw new Error(`The practice Canvas refused the sign-in (${res.status}). After a VM restart its web server can keep refusing good tokens: run docker-compose restart web jobs in ~/canvas-lms-testbed/canvas-lms.`)
        return ((await res.json()) as { session_url: string }).session_url
      }
    }
  }
  const dir = process.env.MOODLE_TESTBED_DIR || join(homedir(), 'moodle-testbed')
  const base = 'http://localhost:8080'
  return {
    platform,
    homeUrl: `${base}/my/`,
    sessionUrl: async () => {
      const key = readFileSync(join(dir, 'login-key.txt'), 'utf8').trim()
      return `${base}/testbed-login.php?${new URLSearchParams({ u: process.env.MOODLE_TESTBED_STUDENT || 'tstudent', k: key })}`
    }
  }
}

export async function schoolIsUp(school: PracticeSchool): Promise<boolean> {
  try {
    const res = await fetch(school.homeUrl, { signal: AbortSignal.timeout(20_000), redirect: 'manual' })
    return res.status > 0 && res.status < 500
  } catch {
    return false
  }
}

export interface AppHandle {
  child: ChildProcess
  port: number
  profile: string
  log: string[]
  stop: () => Promise<void>
}

/** The built app (npm run build:desktop first) on `profile`, its school preset, its AI left unset. */
export async function launchApp(opts: { profile: string; port: number; school: PracticeSchool; extraEnv?: Record<string, string> }): Promise<AppHandle> {
  mkdirSync(opts.profile, { recursive: true })
  const config = join(opts.profile, 'config.json')
  if (!existsSync(config)) {
    writeFileSync(config, JSON.stringify({ portalHomeUrl: opts.school.homeUrl, browserTransport: 'app-browser' }) + '\n')
  }
  const electronDir = join(repoRoot, 'node_modules/electron')
  const bin = join(electronDir, 'dist', readFileSync(join(electronDir, 'path.txt'), 'utf8').trim())
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'AUTOFILL_DEV_ALLOW_SUBMIT', 'MOCK_SOLVER', 'MOCK_BROWSER', 'GEMINI_API_KEY']) delete env[k]
  Object.assign(env, opts.extraEnv)
  // The practice school's invented student may be handed work in (an unpackaged build otherwise runs
  // every task as Review first); this profile only ever points at that school (config.json above).
  env.AUTOFILL_DEV_ALLOW_SUBMIT = '1'
  env.AUTOFILL_DEV_USER_DATA = opts.profile
  env.AUTOFILL_DELIVERABLES_DIR = join(opts.profile, 'deliverables')
  env.DEV_HARNESS = '1'
  if (process.env.REHEARSAL_AI === 'stand-in') env.AUTOFILL_STAND_IN_AI = '1'
  // Nothing of a rehearsal may show a window or take focus from the person using the computer
  if (!('AUTOFILL_HIDDEN' in (opts.extraEnv ?? {}))) env.AUTOFILL_HIDDEN = '1'
  env.DEV_HARNESS_PORT = String(opts.port)
  const child = spawn(bin, [join(repoRoot, 'apps/desktop')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const log: string[] = []
  const keep = (d: Buffer): void => {
    for (const line of String(d).split('\n')) if (line.trim()) log.push(line.trim())
  }
  child.on('exit', (code, signal) => log.push(`[rehearsal] the app exited (code ${code}, signal ${signal})`))
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  const handle: AppHandle = {
    child,
    port: opts.port,
    profile: opts.profile,
    log,
    stop: async () => {
      // The tray app ignores SIGTERM and would keep the port and its profile for the next run; ask it to quit, then force it
      if (child.exitCode === null) await fetch(`http://127.0.0.1:${opts.port}/stop`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => undefined)
      for (let i = 0; i < 10 && child.exitCode === null; i++) await sleep(500)
      if (child.exitCode === null) child.kill('SIGKILL')
      await sleep(300)
    }
  }
  for (let i = 0; i < 90; i++) {
    try {
      const h = await fetch(`http://127.0.0.1:${opts.port}/health`, { signal: AbortSignal.timeout(2000) })
      if (h.ok) return handle
    } catch {
      /* not up yet */
    }
    await sleep(1000)
  }
  await handle.stop()
  throw new Error('The app did not start within 90 seconds.')
}

export class Desk {
  constructor(readonly port: number) {}
  private get base(): string {
    return `http://127.0.0.1:${this.port}`
  }
  async get<T>(path: string): Promise<T> {
    const r = await fetch(`${this.base}${path}`, { signal: AbortSignal.timeout(120_000) })
    if (!r.ok) throw new Error(`GET ${path} ${r.status}`)
    return (await r.json()) as T
  }
  async post<T>(path: string, body: unknown = {}): Promise<T> {
    const r = await fetch(`${this.base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000)
    })
    const text = await r.text()
    if (!r.ok) throw new Error(`POST ${path} ${r.status}: ${text.slice(0, 300)}`)
    return JSON.parse(text) as T
  }
  async ui<T>(script: string): Promise<T> {
    return (await this.post<{ result: T }>('/student/ui', { target: 'desk', script })).result
  }
  async text(): Promise<string> {
    return this.ui<string>('document.body.innerText')
  }
  async state(): Promise<AppState> {
    return this.get<AppState>('/student/state')
  }
  async shot(outPath: string): Promise<void> {
    await this.post('/student/screenshot', { target: 'desk', outPath })
  }
  async clickButton(label: string, exact = true): Promise<boolean> {
    return this.ui<boolean>(`(() => {
      const needle = ${JSON.stringify(label.toLowerCase())};
      const b = [...document.querySelectorAll('button')].find((x) => {
        if (x.disabled) return false;
        const t = (x.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        return ${exact ? 't === needle' : 't.includes(needle)'};
      });
      if (!b) return false;
      b.click();
      return true;
    })()`)
  }
  async setInput(ariaLabel: string, value: string): Promise<boolean> {
    return this.ui<boolean>(`(() => {
      const i = document.querySelector('input[aria-label=${JSON.stringify(ariaLabel)}]');
      if (!i) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)});
      i.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
  }
  async openTab(label: string): Promise<boolean> {
    return this.ui<boolean>(`(() => {
      const item = [...document.querySelectorAll('.dash-nav-item')].find((b) => (b.querySelector(':scope > span:not(.dash-nav-icon):not(.dash-badge)')?.textContent || '').trim() === ${JSON.stringify(label)});
      if (!item) return false;
      item.click();
      return true;
    })()`)
  }
}

export interface MissionItem {
  id: string
  title: string
  course: string
  itemType: string
  bucket: string
  status: string
  note?: string
  completionMode?: string
  workLane?: string
  result?: { submitted?: boolean; ranAs?: string }
}
export interface AppState {
  running?: boolean
  progress?: { active?: boolean; label?: string; detail?: string }
  mission?: { status?: string; items: MissionItem[] } | null
  courseMap: Array<{ name: string }>
  apiKey: { source: string }
}

/** Signs the invented student in the way the test beds' own app.sh does: one-time session address, no password. */
export async function signInPracticeStudent(desk: Desk, school: PracticeSchool): Promise<void> {
  const url = await school.sessionUrl()
  await desk.post('/testbed/open-local', { url, keep: true })
  await desk.get('/browser/sign-in?check=1')
}

/** The captain's saved free key, read from the project's own .env without printing it. */
export function savedFreeKey(): string {
  // Stage one (does the app handle answers correctly) needs no live AI: the app's own stand-in answers
  if (process.env.REHEARSAL_AI === 'stand-in') return `${'AIza'}SyStandInKeyForRehearsal0000000000000` // a made-up key of the right shape; the stand-in answers, nothing is sent anywhere
  // A key handed to the run through the environment (Secrets) wins over the project's .env
  if (process.env.REHEARSAL_AI_KEY?.trim()) return process.env.REHEARSAL_AI_KEY.trim()
  const candidates = [join(repoRoot, '.env'), join(homedir(), 'Desktop', 'Noth teleprompt', '.env')]
  for (const f of candidates) {
    if (!existsSync(f)) continue
    const m = readFileSync(f, 'utf8').match(/^GEMINI_API_KEY=(.+)$/m)
    if (m) return m[1].trim()
  }
  throw new Error('No saved free key (GEMINI_API_KEY in the project .env).')
}
