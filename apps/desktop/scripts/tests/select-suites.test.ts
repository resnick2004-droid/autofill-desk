/**
 * Suite filter for npm run test:autofill (AUTOFILL_TEST_SUITES). Intent: a named suite runs alone,
 * an unknown name fails, and an unset filter keeps running every suite (the gate's default).
 * Fixture: suite titles shaped like the ones in tests/suites.ts. Standalone script: run by
 * scripts/tests/run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import { parseSuiteFilter, selectSuites } from './select-suites'

const all = [
  { name: 'Scorecard & case files (stage lines, honest status)' },
  { name: 'Autosave guard (pages that save as you type are never typed into)' },
  { name: 'Course outline' }
]

assert.equal(parseSuiteFilter(undefined), null, 'unset means every suite')
assert.equal(parseSuiteFilter('  , '), null, 'blank means every suite')
assert.deepEqual(parseSuiteFilter(' Scorecard , autosave guard,'), ['scorecard', 'autosave guard'])

assert.deepEqual(selectSuites(all, null).map((s) => s.name), all.map((s) => s.name), 'no filter keeps every suite')
assert.deepEqual(
  selectSuites(all, ['autosave guard', 'scorecard']).map((s) => s.name),
  [all[0].name, all[1].name],
  'named suites run alone, in suite order'
)
assert.deepEqual(selectSuites(all, ['course']).map((s) => s.name), [all[2].name])
assert.throws(
  () => selectSuites(all, ['scorecrd']),
  /names no suite: scorecrd\. Known suites:[\s\S]*Course outline/,
  'a misspelled name fails and lists the known suites'
)

console.log('select-suites: 6 checks passed')
