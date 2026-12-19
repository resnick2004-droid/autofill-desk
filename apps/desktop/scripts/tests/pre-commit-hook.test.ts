/**
 * The pre-commit hook (.githooks/pre-commit) blocks a commit that holds an API key or private files.
 *
 * Regression (2026-12-17): the key scan ended its pipeline in `grep -q` under `set -o pipefail`.
 * On a large staged diff grep left at the first match, the writer before it died of SIGPIPE, and
 * the pipeline counted as "no match" — a key at the top of a big commit went through.
 *
 * Each case stages files in a throwaway repo and runs the real hook there. Only file names and
 * text files are staged, so the hook's typecheck and page-script steps never start.
 * Standalone script: run by scripts/tests/run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

function findHook(): string {
  for (const start of [process.cwd(), __dirname]) {
    let dir = start
    for (let i = 0; i < 8; i++) {
      const candidate = join(dir, '.githooks', 'pre-commit')
      if (existsSync(candidate)) return candidate
      dir = dirname(dir)
    }
  }
  throw new Error('.githooks/pre-commit not found from the repo root or the test folder')
}

const hook = findHook()
// Built at run time so this file never holds a key-shaped string the hook itself would refuse.
const fakeKey = ['sk', 'ant', 'a'.repeat(32)].join('-')
const filler = Array.from({ length: 60_000 }, (_, i) => `ordinary line ${i} of a long generated file`).join('\n')

function hookExitFor(files: Record<string, string>): number {
  const repo = mkdtempSync(join(tmpdir(), 'pre-commit-hook-'))
  try {
    const git = (...args: string[]): void => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
    }
    git('init', '-q')
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true })
      writeFileSync(join(repo, name), text)
    }
    git('add', '-A', '-f')
    const run = spawnSync('bash', [hook], { cwd: repo, encoding: 'utf8' })
    assert.notEqual(run.status, null, 'the hook ran to an exit code')
    return run.status as number
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
}

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed++
  console.log(`  ok - ${name}`)
}

console.log('pre-commit-hook.test.ts')

test('a key on the first line of a large staged diff is blocked (the SIGPIPE regression)', () => {
  assert.equal(hookExitFor({ 'notes.txt': `key = "${fakeKey}"\n${filler}\n` }), 1)
})

test('a key at the end of a large staged diff is blocked', () => {
  assert.equal(hookExitFor({ 'notes.txt': `${filler}\nkey = "${fakeKey}"\n` }), 1)
})

test('a key in a small staged diff is blocked', () => {
  assert.equal(hookExitFor({ 'notes.txt': `key = "${fakeKey}"\n` }), 1)
})

test('a large staged diff with no key passes', () => {
  assert.equal(hookExitFor({ 'notes.txt': `${filler}\n` }), 0)
})

test('.env files and private coursework folders are blocked by name, at any depth', () => {
  assert.equal(hookExitFor({ '.env': 'A=1\n' }), 1)
  assert.equal(hookExitFor({ 'apps/api/.env.local': 'A=1\n' }), 1)
  assert.equal(hookExitFor({ 'data/eval-set/case-1/page.txt': 'saved page\n' }), 1)
  assert.equal(hookExitFor({ 'data/course-context.json': '{}\n' }), 1)
})

test("the Course Model's saved data is blocked in every file it keeps, its code is not", () => {
  for (const f of ['model.json', 'sources.json', 'tree.json', 'items/ab12.json']) {
    assert.equal(hookExitFor({ [`userdata/course-model/econ-210/${f}`]: '{}\n' }), 1, f)
  }
  assert.equal(hookExitFor({ 'userdata/course-model/routes.json': '{}\n' }), 1)
  assert.equal(hookExitFor({ 'userdata/course-model/portals.json': '{}\n' }), 1)
  assert.equal(hookExitFor({ 'userdata/course-model/.migrated.json': '{}\n' }), 1)
  assert.equal(hookExitFor({ 'userdata/course-model-legacy/course-context.json': '{}\n' }), 1)
  assert.equal(hookExitFor({ 'apps/desktop/electron/services/autofill/portal/course-model/NOTES.txt': 'code folder\n', 'apps/desktop/scripts/tests/course-model.test.txt': 'a test named for it\n' }), 0)
})

test('.env.example and ordinary files pass', () => {
  assert.equal(hookExitFor({ '.env.example': 'A=\n', 'README.txt': 'hello\n' }), 0)
})

console.log(`PASS (${passed} checks)`)
