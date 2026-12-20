/**
 * `npm run release:local -- <version> [--publish] [--skip-windows]`: builds the Mac and Windows installers on this
 * computer and, with --publish, uploads them as a release of the public downloads repository.
 *
 * Why here and not only in `.github/workflows/release.yml`: that workflow needs GitHub Actions
 * minutes, which this account does not have (hard limit 2: no spending). The uploaded files are the
 * same, so the update address (`UPDATE_FEED_URL`) reads either.
 *
 * --skip-windows leaves the Windows installer out (a quicker Mac-only rehearsal).
 * Without --publish nothing leaves this computer: it builds and lists what it would upload.
 * Upload uses the computer's own `gh` sign-in; no token is stored.
 *
 * A version with a dash (1.2.0-test.1) uploads as a pre-release, which the update address's
 * `latest` skips, so a rehearsal never reaches students.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RELEASES_REPO = 'resnick2004-droid/autofill-desk-releases'
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const root = resolve(desktop, '..', '..')
const args = process.argv.slice(2)
const version = (args.find((a) => !a.startsWith('--')) || '').replace(/^v/, '')
const publish = args.includes('--publish')
const skipWindows = args.includes('--skip-windows')

function fail(message) {
  console.error(`RELEASE FAILED: ${message}`)
  process.exit(1)
}
function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', cwd: root, ...opts })
  if (r.status !== 0) fail(`${cmd} ${cmdArgs.slice(0, 3).join(' ')} exited with ${r.status}`)
}

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail('give a version such as 1.2.0 or 1.2.0-test.1')
if (publish && skipWindows && !version.includes('-')) {
  // The update address reads the newest release's latest.yml, so a full release without Windows
  // would leave every installed Windows copy unable to check and offer Windows students nothing.
  fail('--skip-windows with --publish is only for a pre-release (a version with a dash)')
}
const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim()
if (dirty) fail('the working copy has uncommitted changes; release a committed version')

const release = join(desktop, 'release')
rmSync(release, { recursive: true, force: true })

// Every build: the tag's version in the files, no update-channel file name (a dash version would
// otherwise write test-mac.yml, which the app never reads), nothing uploaded by electron-builder.
const common = ['--publish', 'never', `-c.extraMetadata.version=${version}`, '-c.detectUpdateChannel=false']
const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
run('npm', ['run', 'build:shared'])
// Ad-hoc signature (identity "-"): no certificate or keychain. Without any signature macOS calls a
// downloaded copy on Apple silicon "damaged" with no way to open it; with one, System Settings
// offers Open Anyway.
run('npm', ['run', 'package:mac', '--workspace=@copilot/desktop', '--', ...common, '-c.mac.notarize=false', '-c.mac.identity=-', '-c.mac.hardenedRuntime=false'], { env })
if (!skipWindows) run('npm', ['run', 'package:win', '--workspace=@copilot/desktop', '--', ...common], { env })

const wanted = /(\.dmg|\.zip|\.exe|\.blockmap|^latest(-mac)?\.yml)$/
const files = readdirSync(release).filter((f) => wanted.test(f)).sort()
if (!files.some((f) => f === 'latest-mac.yml')) fail('no latest-mac.yml was produced')
if (!files.some((f) => /\.dmg$/.test(f))) fail('no .dmg was produced')
if (!skipWindows && !files.some((f) => /^AutoFill-Desk-Setup-.*\.exe$/.test(f))) fail('no Windows installer was produced')
if (files.some((f) => /\s/.test(f))) fail('a file name holds a space; GitHub would rename it and break the version files')
console.log(`\nBuilt ${files.length} files for ${version}:\n${files.map((f) => `  ${f}`).join('\n')}`)

if (!publish) {
  console.log(`\nNothing was uploaded. Run again with --publish to create release v${version} in ${RELEASES_REPO}.`)
  process.exit(0)
}

// The version is injected at build time (package.json stays 1.0.0), so the release names the commit
// it was built from; a reported version can then be traced to its code.
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim()
const notes = join(mkdtempSync(join(tmpdir(), 'autofill-release-')), 'notes.md')
writeFileSync(
  notes,
  [
    'Download the file for your computer:',
    '- Mac with Apple silicon (M1 or newer): the `-arm64.dmg`',
    '- Mac with an Intel processor: the `-x64.dmg`',
    '- Windows: `AutoFill-Desk-Setup-*.exe`',
    '',
    'This build is not yet signed by Apple or Microsoft, so your computer warns you the first time.',
    'On a Mac: open the app once, then System Settings, Privacy & Security, scroll down and choose **Open Anyway**.',
    'On Windows: choose More info, then Run anyway.',
    `Built from source commit ${commit}.`,
    '',
    'Download only from this page. The `.zip`, `.blockmap` and `.yml` files are for the app\'s own update check.'
  ].join('\n')
)
const ghArgs = ['release', 'create', `v${version}`, ...files.map((f) => join(release, f)), '--repo', RELEASES_REPO, '--title', `AutoFill Desk ${version}`, '--notes-file', notes]
if (version.includes('-')) ghArgs.push('--prerelease')
run('gh', ghArgs)
console.log(`\nPublished v${version}: https://github.com/${RELEASES_REPO}/releases/tag/v${version}`)
