/**
 * Updates & help (PLAN.md G3): the update check against a local release folder (no internet), and
 * the problem report, which must hold no key, sign-in token, web address, home-folder name, name
 * the app knows (student, course, task, portal) or quoted text, and is saved exactly as shown.
 * Invented values only.
 */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIAGNOSTICS_CHANNELS, type AutoFillLogEntry, type UpdateCheckResult } from '@copilot/shared'
import { diagnosticsRequestHandlers } from '../../electron/ipc/diagnostics-handlers'
import { buildProblemReport, problemReportFileName, saveProblemReport, shownPath, withoutQuotedText } from '../../electron/services/diagnostics/problem-report'
import { UPDATE_FEED_URL, checkForUpdate, cleanFeedUrl, installerFor, compareVersions, feedFileFor, parseFeed, type FetchLike } from '../../electron/services/diagnostics/update-check'
import type { TestSuite } from './suites'

/** A file of the desktop app: tests run from the repository root or from apps/desktop. */
const desktopFile = (...parts: string[]): string =>
  [join(process.cwd(), 'apps/desktop', ...parts), join(process.cwd(), ...parts)].find((f) => existsSync(f)) ?? join(process.cwd(), ...parts)

const realFetch: FetchLike = (url, init) => fetch(url, init)

/** A local release folder: path → [status, body]; '/hang/...' never answers. */
async function releaseServer(files: Record<string, [number, string]>): Promise<{ base: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const path = (req.url || '').split('?')[0]
    if (path.startsWith('/hang/')) return
    const hit = files[path]
    res.writeHead(hit ? hit[0] : 404, { 'content-type': 'text/yaml' })
    res.end(hit ? hit[1] : 'not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    base: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

const yml = (version: string, path = `AutoFill-Desk-${version}-arm64-mac.zip`): string =>
  `version: ${version}\nfiles:\n  - url: ${path}\n    sha512: abc\n    size: 1\npath: ${path}\nsha512: abc\nreleaseDate: '2027-01-05T10:00:00.000Z'\n`

export const suite: TestSuite = {
  name: 'Updates & help: update check and a problem report safe to share',
  run: async (ctx) => {
    const step = (n: string): void => ctx.step?.(n)

    step('versions, version files and update addresses')
    assert.ok(compareVersions('1.2.0', '1.1.9') > 0)
    assert.ok(compareVersions('1.10.0', '1.9.0') > 0)
    assert.equal(compareVersions('v1.0.0', '1.0.0'), 0)
    assert.ok(compareVersions('1.1.0-beta.1', '1.1.0') < 0)
    assert.ok(compareVersions('1.1.0-beta.1', '1.0.0') > 0)
    assert.equal(feedFileFor('darwin'), 'latest-mac.yml')
    assert.equal(feedFileFor('win32'), 'latest.yml')
    assert.equal(parseFeed('files:\n  - url: x.zip\n'), null)
    assert.equal(parseFeed("version: '1.3.0'\npath: a.zip\n")?.version, '1.3.0')
    assert.equal(parseFeed('version: v01.4.0+build.7\n')?.version, '1.4.0', 'shown rebuilt from its parts')
    assert.equal(parseFeed('version: 1.4.0-beta.2\n')?.version, '1.4.0-beta.2')
    assert.equal(parseFeed('version: 1.4.0 click here to claim a prize\n'), null)
    assert.equal(parseFeed(`version: 1.4.0-${'x'.repeat(200)}\n`), null)
    assert.equal(cleanFeedUrl(''), null)
    assert.equal(cleanFeedUrl('http://updates.example.com/desk'), null, 'plain http only to this computer')
    assert.equal(cleanFeedUrl('https://updates.example.com/desk?token=abc'), null, 'no query: it would be sent on every check')
    assert.equal(cleanFeedUrl('https://u:p@updates.example.com/'), null)
    assert.equal(cleanFeedUrl('https://updates.example.com/desk'), 'https://updates.example.com/desk/')

    const srv = await releaseServer({
      '/newer/latest-mac.yml': [200, yml('1.4.0')],
      '/real/latest-mac.yml': [200, readFileSync(desktopFile('scripts/tests/fixtures/latest-mac.real.yml'), 'utf8')],
      '/newer/latest.yml': [200, yml('1.4.0', 'AutoFill-Desk-Setup-1.4.0.exe')],
      '/same/latest-mac.yml': [200, yml('1.0.0')],
      '/beta/latest-mac.yml': [200, yml('1.0.0-beta.3')],
      '/offsite/latest-mac.yml': [200, yml('2.0.0', 'https://elsewhere.example.net/evil.zip')],
      '/garbage/latest-mac.yml': [200, '<html>Sign in to continue</html>'],
      '/broken/latest-mac.yml': [500, 'oops']
    })
    try {
      const run = (feed: string | undefined, platform = 'darwin', timeoutMs?: number) =>
        checkForUpdate({ feedUrl: feed, currentVersion: '1.0.0', platform, fetchImpl: realFetch, timeoutMs, now: () => new Date('2026-12-19T12:00:00Z') })

      step('no update address: says so, asks nothing')
      let asked = 0
      const counting: FetchLike = (u, i) => {
        asked++
        return realFetch(u, i)
      }
      const none = await checkForUpdate({ feedUrl: '', currentVersion: '1.0.0', platform: 'darwin', fetchImpl: counting })
      assert.deepEqual(none.result, { status: 'not-set-up', currentVersion: '1.0.0' })
      assert.equal(asked, 0)

      step('a newer version: its version, and its download inside the update address')
      const newer = await run(`${srv.base}/newer`)
      assert.equal(newer.result.status, 'newer')
      assert.equal((newer.result as Extract<UpdateCheckResult, { status: 'newer' }>).latestVersion, '1.4.0')
      assert.equal(newer.downloadUrl, `${srv.base}/newer/AutoFill-Desk-1.4.0-arm64-mac.zip`)
      const win = await run(`${srv.base}/newer`, 'win32')
      assert.equal(win.downloadUrl, `${srv.base}/newer/AutoFill-Desk-Setup-1.4.0.exe`)

      step('a version file electron-builder really wrote: the installer for this Mac, not the update archive')
      const real = (arch: string) =>
        checkForUpdate({ feedUrl: `${srv.base}/real`, currentVersion: '1.0.0', platform: 'darwin', arch, fetchImpl: realFetch })
      assert.equal((await real('arm64')).downloadUrl, `${srv.base}/real/AutoFill-Desk-1.1.0-arm64.dmg`)
      assert.equal((await real('x64')).downloadUrl, `${srv.base}/real/AutoFill-Desk-1.1.0-x64.dmg`)
      assert.equal(installerFor(['a-x64.zip'], 'darwin', 'arm64'), undefined, 'an archive alone is never an installer')

      step('the built-in update address is the public releases address electron-builder writes into its version files')
      assert.equal(cleanFeedUrl(UPDATE_FEED_URL), UPDATE_FEED_URL, 'https, ends in a slash, no query')
      const builderYml = readFileSync(desktopFile('electron-builder.yml'), 'utf8')
      assert.equal(/^publish:\s*\n(?:\s+.*\n)*?\s+url:\s*(\S+)/m.exec(builderYml)?.[1], UPDATE_FEED_URL)

      step('a download elsewhere on the same site is never offered: another repository, an absolute address')
      for (const path of ['../../someone-else/repo/releases/download/v9/app.dmg', 'https://127.0.0.1:1/real/x.dmg', '/other/app.dmg']) {
        const hostile = await checkForUpdate({ feedUrl: `${srv.base}/newer`, currentVersion: '1.0.0', platform: 'darwin', fetchImpl: async () => ({ ok: true, status: 200, text: async () => yml('9.0.0', path) }) })
        assert.equal(hostile.downloadUrl, `${srv.base}/newer/`, path)
      }

      step('the same version, or a pre-release of it: up to date')
      assert.equal((await run(`${srv.base}/same`)).result.status, 'current')
      assert.equal((await run(`${srv.base}/beta`)).result.status, 'current')

      step('a download on another site is never opened: the update address stands instead')
      assert.equal((await run(`${srv.base}/offsite`)).downloadUrl, `${srv.base}/offsite/`)

      step('missing, failing, not a version file, or no answer in time: could not reach')
      assert.equal((await run(`${srv.base}/missing`)).result.status, 'unreachable')
      assert.equal((await run(`${srv.base}/broken`)).result.status, 'unreachable')
      assert.equal((await run(`${srv.base}/garbage`)).result.status, 'unreachable')
      assert.equal((await run(`${srv.base}/hang`, 'darwin', 300)).result.status, 'unreachable')
      assert.equal((await run('http://127.0.0.1:1/closed')).result.status, 'unreachable')

      step('a redirect to plain http on another site, or an answer declared too large: could not reach')
      const redirected: FetchLike = async () => ({ ok: true, status: 200, url: 'http://elsewhere.example.net/x/latest-mac.yml', text: async () => yml('9.0.0') })
      assert.equal((await checkForUpdate({ feedUrl: 'https://updates.example.com/desk', currentVersion: '1.0.0', platform: 'darwin', fetchImpl: redirected })).result.status, 'unreachable')
      const huge: FetchLike = async () => ({ ok: true, status: 200, headers: { get: (n) => (n === 'content-length' ? String(10_000_000) : null) }, text: async () => yml('9.0.0') })
      assert.equal((await checkForUpdate({ feedUrl: 'https://updates.example.com/desk', currentVersion: '1.0.0', platform: 'darwin', fetchImpl: huge })).result.status, 'unreachable')

      step('the bridge opens a download only after a check found a newer version')
      const opened: string[] = []
      const makeHandlers = (feed: string) =>
        diagnosticsRequestHandlers({
          crashLogDir: join(tmpdir(), 'none'),
          appVersion: '1.0.0',
          platform: 'darwin',
          feedUrl: feed,
          fetchImpl: realFetch,
          logs: () => [],
          privateNames: () => [],
          downloadsDir: () => tmpdir(),
          openExternal: async (u) => {
            opened.push(u)
          },
          showInFolder: () => undefined
        })
      const h = makeHandlers(`${srv.base}/newer`)
      assert.equal(await h[DIAGNOSTICS_CHANNELS.VERSION](), '1.0.0')
      assert.equal(await h[DIAGNOSTICS_CHANNELS.LAST_UPDATE_CHECK](), null)
      assert.equal(await h[DIAGNOSTICS_CHANNELS.OPEN_UPDATE](), false)
      await h[DIAGNOSTICS_CHANNELS.CHECK_FOR_UPDATE]()
      assert.equal(await h[DIAGNOSTICS_CHANNELS.OPEN_UPDATE](), true)
      assert.deepEqual(opened, [`${srv.base}/newer/AutoFill-Desk-1.4.0-arm64-mac.zip`])
      step('a release published after the last check: the download opened is the newest, not a missing file')
      let calls = 0
      const moving: FetchLike = async () => ({ ok: true, status: 200, text: async () => yml(calls++ === 0 ? '1.4.0' : '1.5.0') })
      const stale = diagnosticsRequestHandlers({
        crashLogDir: join(tmpdir(), 'none'), appVersion: '1.0.0', platform: 'darwin', arch: 'arm64', feedUrl: `${srv.base}/newer`,
        fetchImpl: moving, logs: () => [], privateNames: () => [], downloadsDir: () => tmpdir(),
        openExternal: async (u) => { opened.push(u) }, showInFolder: () => undefined
      })
      await stale[DIAGNOSTICS_CHANNELS.CHECK_FOR_UPDATE]()
      assert.equal(await stale[DIAGNOSTICS_CHANNELS.OPEN_UPDATE](), true)
      assert.equal(opened[opened.length - 1], `${srv.base}/newer/AutoFill-Desk-1.5.0-arm64-mac.zip`)
      const same = makeHandlers(`${srv.base}/same`)
      await same[DIAGNOSTICS_CHANNELS.CHECK_FOR_UPDATE]()
      assert.equal(await same[DIAGNOSTICS_CHANNELS.OPEN_UPDATE](), false)
    } finally {
      await srv.close()
    }

    step('quoted text in any of the usual quote marks is left out')
    assert.equal(withoutQuotedText('Opening "Week 1 Response" (HIST-210)'), 'Opening "…" (HIST-210)')
    assert.equal(withoutQuotedText('in: [named] “Week 1 Lecture Notes” — 357 chars'), 'in: [named] “…” — 357 chars')
    assert.equal(withoutQuotedText('clicked «Commencer» then ‘Next’'), 'clicked «…» then ‘…’')

    step('the problem report holds no key, token, address, home-folder name, known name or quoted text')
    const dir = mkdtempSync(join(tmpdir(), 'af-diagnostics-'))
    try {
      const crashDir = join(dir, 'crash-logs')
      mkdirSync(crashDir)
      writeFileSync(
        join(crashDir, 'crash-2026-12-19T10-00-00.log'),
        [
          'TypeError: Cannot read properties of undefined (reading \'fields\')',
          '    at fillPage (/Users/jordan-student/Library/Application Support/AutoFill Desk/main.js:10:5)',
          'request: https://school.example.edu/d2l/le/123?ou=55&session=SESSIONTOKEN123456 Authorization: Bearer abcdefTOKEN999',
          '{"answer":"The Harbor Ledger shows waiting mattered more than distance","status":"failed"}'
        ].join('\n')
      )
      const logs: AutoFillLogEntry[] = [
        { id: 1, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: '[Autopilot 1/1] Opening "Week 1 Response" (HIST-210)…' },
        { id: 2, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: '[Course] in: [unit-material] “The Harbor Ledger - Okafor (6 pp)” — 4304 chars' },
        { id: 3, timestamp: Date.UTC(2026, 11, 19, 10), level: 'warn', message: '[AI] key AIzaTEST-not-a-real-key busy; retry sk-proj-FAKEFAKEFAKE12' },
        { id: 4, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: 'Navigating to https://school.example.edu/courses/1?login_token=TOKENVALUE77' },
        { id: 5, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: 'Config: /Users/jordan-student/canvas/app-data/config.json' },
        // Names the log prints without quotes
        { id: 6, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: '[CourseMap] HIST 210 - Maritime Trade: 7 modules, 18 files' },
        { id: 7, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: 'Building deliverable files for Week 1 Response…' },
        { id: 8, timestamp: Date.UTC(2026, 11, 19, 10), level: 'info', message: '[External] hist  210: tool opened; signed in as Jordan Rivera on learn.example.edu' }
      ]
      const privateNames = ['Jordan Rivera', 'https://learn.example.edu/', 'HIST 210 - Maritime Trade', 'HIST-210', 'Week 1 Response', undefined, '']
      const report = buildProblemReport({ crashLogDir: crashDir, appVersion: '1.0.0', logs, privateNames })
      for (const secret of [
        'Week 1 Response',
        'The Harbor Ledger',
        'AIzaTEST',
        'sk-proj-FAKE',
        'TOKENVALUE77',
        'SESSIONTOKEN123456',
        'abcdefTOKEN999',
        'jordan-student',
        'waiting mattered',
        'HIST',
        'Maritime',
        'Jordan Rivera',
        'learn.example.edu',
        'school.example.edu'
      ]) {
        assert.ok(!report.text.includes(secret), `the report still holds "${secret}"`)
      }
      assert.match(report.text, /App Version: 1\.0\.0/)
      assert.match(report.text, /Opening "…" \(…\)/, 'the activity stays readable')
      assert.match(report.text, /\[CourseMap\] …: 7 modules, 18 files/)
      assert.match(report.text, /\[web address\]/)
      assert.match(report.text, /TypeError: Cannot read properties of undefined/, 'the crash keeps its error')
      assert.equal(report.bytes, Buffer.byteLength(report.text))

      step('Save writes the report the student was shown, even after newer activity; none before one is made')
      const growing: AutoFillLogEntry[] = [...logs]
      const saveDir = join(dir, 'Saved')
      const bridge = diagnosticsRequestHandlers({
        crashLogDir: crashDir,
        appVersion: '1.0.0',
        platform: 'darwin',
        feedUrl: '',
        fetchImpl: realFetch,
        logs: () => growing,
        privateNames: () => privateNames,
        downloadsDir: () => saveDir,
        openExternal: async () => undefined,
        showInFolder: () => undefined
      })
      const before = (await bridge[DIAGNOSTICS_CHANNELS.SAVE_PROBLEM_REPORT]()) as { ok: boolean }
      assert.equal(before.ok, false)
      const preview = (await bridge[DIAGNOSTICS_CHANNELS.BUILD_PROBLEM_REPORT]()) as { text: string }
      growing.push({ id: 9, timestamp: Date.UTC(2026, 11, 19, 11), level: 'info', message: 'a newer line the student never saw' })
      const after = (await bridge[DIAGNOSTICS_CHANNELS.SAVE_PROBLEM_REPORT]()) as { ok: boolean; shownPath?: string }
      assert.ok(after.ok)
      const savedName = readdirSync(saveDir)[0]
      assert.equal(readFileSync(join(saveDir, savedName), 'utf8'), preview.text)

      step('saved for this user only, under a dated name, shown with ~ for the home folder')
      const out = join(dir, 'Downloads')
      const saved = saveProblemReport(report.text, out, new Date(2026, 11, 19, 4, 7))
      assert.ok(saved.ok && saved.path, saved.error)
      assert.equal(saved.path, join(out, 'AutoFill-Desk-problem-report-2026-12-19-0407.txt'))
      assert.equal(readFileSync(saved.path!, 'utf8'), report.text)
      if (process.platform !== 'win32') assert.equal(statSync(saved.path!).mode & 0o777, 0o600)
      assert.equal(problemReportFileName(new Date(2027, 0, 2, 13, 5)), 'AutoFill-Desk-problem-report-2027-01-02-1305.txt')
      assert.equal(shownPath(join(homedir(), 'Downloads', 'r.txt')), join('~', 'Downloads', 'r.txt'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
