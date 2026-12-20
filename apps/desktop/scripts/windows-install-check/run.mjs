/**
 * `npm run package:win:check`: the Windows installer, as a student gets it.
 *
 *   node run.mjs [--installer <Setup.exe>] [--layout <win-unpacked folder>]
 *
 * On Windows (the default mode): installs the NSIS installer silently into a throwaway folder, runs
 * the installed program's own `--self-check` (electron/self-check.ts), then removes it again. Exit 0
 * when the installed copy passes. Nothing is signed, uploaded or left installed; the self-check works
 * in a data folder of its own.
 *
 * Anywhere (`--layout <folder>`, also run after the install on Windows): checks that the unpacked
 * app holds the files the packaged app cannot start without. This is the part of a Windows build
 * that can be checked on a Mac, where the installer is built but cannot be run.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)

function fail(message) {
  console.error(`WINDOWS CHECK FAILED: ${message}`)
  process.exit(1)
}

/** Files electron-builder.yml `asarUnpack` promises: loaded from disk, never from inside the archive. */
const MUST_EXIST = [
  'resources/app.asar',
  'resources/app.asar.unpacked/out/main/tess',
  'resources/app.asar.unpacked/out/main/tessdata',
  'resources/app.asar.unpacked/out/main/ocr-pictures-worker.js',
  'resources/app.asar.unpacked/out/main/pdfjs-wasm',
  'resources/app.asar.unpacked/out/main/pdfjs-cmaps'
]

export function checkLayout(dir) {
  if (!existsSync(dir)) fail(`no app folder at ${dir}`)
  const exe = readdirSync(dir).find((f) => f.toLowerCase().endsWith('.exe') && !/^(uninstall|elevate)/i.test(f))
  if (!exe) fail(`no program (.exe) in ${dir}`)
  for (const rel of MUST_EXIST) if (!existsSync(join(dir, rel))) fail(`the package lacks ${rel}`)
  const tessdata = readdirSync(join(dir, 'resources/app.asar.unpacked/out/main/tessdata'))
  if (!tessdata.some((f) => f.startsWith('eng'))) fail('the package lacks the English text-recognition model')
  console.log(`layout ok: ${exe}, ${MUST_EXIST.length} required parts present`)
  return join(dir, exe)
}

/** Runs a program to its end; a run past `ms` is killed and counts as a failure. */
function run(program, programArgs, ms, env = process.env) {
  return new Promise((resolveRun) => {
    let out = ''
    const child = spawn(program, programArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true })
    child.stdout.on('data', (d) => ((out += d), process.stdout.write(d)))
    child.stderr.on('data', () => {})
    const timer = setTimeout(() => child.kill('SIGKILL'), ms)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolveRun({ code, out })
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolveRun({ code: -1, out })
    })
  })
}

const layoutArg = flag('--layout')
if (layoutArg) {
  checkLayout(resolve(layoutArg))
  process.exit(0)
}

if (process.platform !== 'win32') fail('installing runs on Windows only; use --layout <folder> to check an unpacked build here')

const releaseDir = join(desktop, 'release')
const installer =
  flag('--installer') ||
  (existsSync(releaseDir) && readdirSync(releaseDir).filter((f) => /Setup.*\.exe$/i.test(f)).map((f) => join(releaseDir, f))[0])
if (!installer || !existsSync(installer)) fail('no installer: run `npm run package:win` first')

const installDir = join(mkdtempSync(join(tmpdir(), 'autofill-win-install-')), 'AutoFill Desk')
const cleanup = async () => {
  const uninstaller = join(installDir, 'Uninstall AutoFill Desk.exe')
  // `_?=` keeps the uninstaller in place until it ends; without it, it copies itself away and returns at once
  if (existsSync(uninstaller)) await run(uninstaller, ['/S', `_?=${installDir}`], 120_000)
  rmSync(dirname(installDir), { recursive: true, force: true })
}

console.log(`installing ${installer} silently into ${installDir}…`)
// NSIS reads /D= as the rest of the line, so it comes last and is never quoted
const installed = await run(installer, ['/S', '/currentuser', `/D=${installDir}`], 300_000)
if (installed.code !== 0) {
  await cleanup()
  fail(`the installer ended with code ${installed.code}`)
}
const program = checkLayout(installDir)

console.log('running the installed copy’s self-check…')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const checked = await run(program, ['--self-check'], 180_000, env)
await cleanup()
if (checked.code !== 0 || !checked.out.includes('SELF-CHECK PASSED')) fail(`the installed copy's self-check ended with code ${checked.code}`)
console.log('WINDOWS INSTALL CHECK PASSED')
