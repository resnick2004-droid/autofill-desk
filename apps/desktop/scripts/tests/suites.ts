/**
 * Extra test suites, one file per feature area (scripts/tests/<area>.test.ts), run by
 * test-autofill.ts after the core suites. Add a suite by adding ONE line to SUITES — keeps parallel
 * work from colliding in the big test file. Use a static import per suite (the test bundle is CJS:
 * no top-level await), e.g. `import { suite as scorecardSuite } from './scorecard.test'`. Each suite runs inside the headless Electron app, gets
 * a hidden BrowserWindow factory for DOM tests, and must make zero network/API calls.
 */
import type { BrowserWindow } from 'electron'
import { suite as specCoverageSuite } from './spec-coverage.test'
import { suite as embeddedToolsSuite } from './embedded-tools.test'
import { suite as scorecardSuite } from './scorecard.test'
import { suite as textWritingSuite } from './text-writing.test'

export interface SuiteContext {
  /** Creates a hidden window for DOM tests; closed automatically after the suite. */
  newWindow: () => BrowserWindow
}

export interface TestSuite {
  name: string
  run: (ctx: SuiteContext) => Promise<void>
}

export const SUITES: TestSuite[] = [
  // one entry per suite, e.g.: scorecardSuite,
  specCoverageSuite,
  embeddedToolsSuite,
  scorecardSuite,
  textWritingSuite,
]
