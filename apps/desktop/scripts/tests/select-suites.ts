/**
 * Picks which suites `npm run test:autofill` runs when AUTOFILL_TEST_SUITES is set, e.g.
 * `AUTOFILL_TEST_SUITES="scorecard,autosave guard" npm run test:autofill`.
 *
 * Each comma-separated term is matched case-insensitively against the suite's title, so a short
 * word is enough. A term that matches no suite fails the run instead of silently running less.
 * Unset or blank runs every suite, which is what `npm run check` relies on.
 */

export function parseSuiteFilter(value: string | undefined): string[] | null {
  const terms = (value ?? '')
    .split(',')
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term !== '')
  return terms.length > 0 ? terms : null
}

export function selectSuites<T extends { name: string }>(all: readonly T[], terms: string[] | null): T[] {
  if (terms === null) return [...all]
  const missing = terms.filter((term) => !all.some((suite) => suite.name.toLowerCase().includes(term)))
  if (missing.length > 0) {
    const known = all.map((suite) => suite.name).join('\n  ')
    throw new Error(`AUTOFILL_TEST_SUITES names no suite: ${missing.join(', ')}. Known suites:\n  ${known}`)
  }
  return all.filter((suite) => terms.some((term) => suite.name.toLowerCase().includes(term)))
}
