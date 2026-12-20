/**
 * `npm run package:check`: builds the app, packs it as an installed copy would be (unsigned, into
 * the system's temp folder) and runs that copy's own `--self-check` (electron/self-check.ts).
 *
 * Why: the dev app loads packages from node_modules and the packaged app has none. A package the
 * bundle still asks for at run time, or a file the text-recognition engine loads from disk that
 * was not shipped, makes an installed copy stop at start or fail on the first scanned reading
 * while every other check passes. Found that way on 2026-12-13 (docs/decisions.md).
 *
 * Nothing is signed for distribution, uploaded or installed; the copy is removed afterwards. The
 * self-check works in a data folder of its own, so nothing of the student's is read. macOS and
 * Windows; exit 0 when the packaged copy passes.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const root = resolve(desktop, '..', '..')
const out = mkdtempSync(join(tmpdir(), 'autofill-package-check-'))
const TIMEOUT_MS = 120_000

function fail(message) {
  console.error(`PACKAGE CHECK FAILED: ${message}`)
  rmSync(out, { recursive: true, force: true })
  process.exit(1)
}

const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version
const platformFlag = process.platform === 'darwin' ? '--mac' : process.platform === 'win32' ? '--win' : null
if (!platformFlag) fail(`not set up for ${process.platform}`)
// Node refuses to start a .cmd file on Windows without a shell (EINVAL since the 2024 security fix)
const shell = process.platform === 'win32'
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const builder = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder')

console.log('building the app…')
execFileSync(npm, ['run', 'build:desktop'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell })

// A package folded into the bundle that asks for an optional add-on which is not installed gets a
// stand-in from the build: empty in this build, and a line that stops the app at start in the dev
// build (`npm run dev`), which this check never runs. Its presence is the sign in both.
const mainBundle = readFileSync(join(root, 'apps', 'desktop', 'out', 'main', 'index.js'), 'utf8')
if (mainBundle.includes('__viteOptionalPeerDep')) {
  fail('the bundle holds a stand-in for an optional package that is not installed: the dev build stops on it at start. Leave that package outside the bundle (rollupOptions.external in electron.vite.config.ts)')
}

console.log(`packing an unsigned copy (Electron ${electronVersion})…`)
try {
  execFileSync(
    builder,
    [platformFlag, '--dir', `--${process.arch}`, '--config', 'electron-builder.yml', `-c.electronVersion=${electronVersion}`, '-c.mac.notarize=false', '-c.mac.identity=null', `-c.directories.output=${out}`, '--publish', 'never'],
    { cwd: desktop, stdio: ['ignore', 'ignore', 'inherit'], shell, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } }
  )
} catch {
  fail('the app could not be packed')
}

/** The packed copy's own program file. */
function findProgram() {
  for (const dir of readdirSync(out)) {
    const base = join(out, dir)
    if (!statSync(base).isDirectory()) continue
    if (process.platform === 'darwin') {
      const appName = readdirSync(base).find((f) => f.endsWith('.app'))
      if (appName) {
        const macos = join(base, appName, 'Contents', 'MacOS')
        return { program: join(macos, readdirSync(macos)[0]), bundle: join(base, appName) }
      }
    } else if (dir.endsWith('-unpacked')) {
      const exe = readdirSync(base).find((f) => f.endsWith('.exe'))
      if (exe) return { program: join(base, exe), bundle: base }
    }
  }
  return null
}
const found = findProgram()
if (!found) fail('the packed copy was not found')

// An unsigned copy does not start on Apple processors: sign it for this computer only
if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--deep', '--sign', '-', found.bundle], { stdio: 'ignore' })

console.log('running the packed copy’s self-check…')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(found.program, ['--self-check'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let printed = ''
child.stdout.on('data', (d) => {
  printed += d
  process.stdout.write(d)
})
child.stderr.on('data', () => {})
const timer = setTimeout(() => {
  child.kill('SIGKILL')
  fail(`the packed copy did not finish in ${TIMEOUT_MS / 1000} s: it most likely stopped at start on an error (a package it loads at run time was not folded into the bundle)`)
}, TIMEOUT_MS)
child.on('exit', (code) => {
  clearTimeout(timer)
  rmSync(out, { recursive: true, force: true })
  if (code === 0 && printed.includes('SELF-CHECK PASSED')) {
    console.log('PACKAGE CHECK PASSED')
    process.exit(0)
  }
  console.error(`PACKAGE CHECK FAILED: the packed copy's self-check ended with code ${code}`)
  process.exit(1)
})
