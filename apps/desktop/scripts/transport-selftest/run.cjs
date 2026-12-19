/**
 * Runs the app-browser transport self-test (scripts/transport-selftest/selftest.ts, bundled to
 * out/transport-selftest.cjs) twice on one throwaway profile under the OS temp folder: phase 1, then
 * phase 2 after a restart (the sign-in cookies must survive it). Removes the profile afterwards.
 * Never the app's data folder; local pages only.
 */
const { spawnSync } = require('node:child_process')
const { mkdtempSync, rmSync, existsSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const bundle = resolve(__dirname, '..', '..', 'out', 'transport-selftest.cjs')
if (!existsSync(bundle)) {
  console.error(`missing ${bundle} — build it first (npm run test:transport does)`)
  process.exit(2)
}
// The electron package, required from plain node, gives the path of its binary
const electronBin = require('electron')
const profile = mkdtempSync(join(tmpdir(), 'autofill-transport-selftest-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.AUTOFILL_EVAL
delete env.MOCK_BROWSER
delete env.AUTOFILL_DEV_USER_DATA

let code = 0
try {
  for (const phase of ['1', '2']) {
    console.log(`\n── app-browser transport self-test, phase ${phase}${phase === '2' ? ' (after a restart)' : ''} ──`)
    const r = spawnSync(electronBin, [bundle, '--profile', profile, '--phase', phase], { stdio: 'inherit', env, timeout: 240_000 })
    if (r.status !== 0) {
      code = r.status || 1
      console.error(`phase ${phase} failed (exit ${r.status}${r.signal ? `, ${r.signal}` : ''})`)
      break
    }
  }
} finally {
  rmSync(profile, { recursive: true, force: true })
}
console.log(code === 0 ? '\nTRANSPORT SELF-TEST PASSED' : '\nTRANSPORT SELF-TEST FAILED')
process.exit(code)
