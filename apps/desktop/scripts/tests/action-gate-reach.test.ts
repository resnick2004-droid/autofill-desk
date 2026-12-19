/**
 * The reach guard: a test that fails when a new path reaches the transport without the gate (the
 * task's goal). Four facts, scanned over every product file in electron/services/autofill:
 *
 *  1. A call to a page-touching helper (click, type, submit, screen input) passes a gate ticket as an
 *     argument and sits in a file that imports the gate. The helpers themselves throw without an
 *     issued ticket (action-gate.test.ts); this fails the build before that happens at run time.
 *  2. A page-touching script (a click, a fill, a step navigation) is run through `executeInLockedTab`
 *     only from the helper modules that take a ticket — never from a new path of its own.
 *  3. The course-reading scripts that click (outline entry, table-of-contents entry, the AI
 *     navigator's expander) are built only inside `actWithTicket(…)`, which needs the read-only walk
 *     gate's ticket.
 *  4. Only the two gate modules make tickets.
 *  5. The course reading's clicking page scripts (`PAGE_…` constants) are called only inside one of
 *     those builders. Field restore, which puts a field back to the student's own earlier value,
 *     is the deliberate exception: it is a helper module and carries no ticket.
 *
 * The scanner is proven able to fail: it is run on a made-up file that skips the gate.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '../../electron/services/autofill')

/** Helpers that touch the page; each call must pass a gate ticket. */
const GUARDED = ['clickBrowserNavElement', 'clickAndFollowNewTab', 'clickBrowserQuestionSubmit', 'runBrowserStepNavigation', 'applyBrowserDomAnswerAnimated', 'applyBrowserDomAnswers', 'runFillSteps']
/** Builders of scripts that click or type; only the ticketed helper modules may run them. */
/** Builders of the course reading's clicking scripts; each is built inside `actWithTicket(`. */
const READING_CLICK_SCRIPTS = ['buildNavigatorClickScript', 'buildClickInPageNavEntryScript', 'buildCourseOutlineOpenScript', 'buildEmailRowOpenScript']
/** Page scripts that click for the course reading; each is called only inside the named builder above, so the builders are the one way to run them. */
const READING_CLICK_PAGE_SCRIPTS = ['PAGE_NAVIGATOR_CLICK', 'PAGE_IN_PAGE_NAV_CLICK', 'PAGE_COURSE_OUTLINE_OPEN', 'PAGE_EMAIL_ROW_OPEN']
const MUTATING_SCRIPTS = ['buildClickNavElementScript', 'buildStepNavigationScript', 'buildQuestionSubmitClickScript', 'buildFillerScript', 'buildSingleFieldAnimateStartScript', 'buildSingleFieldAsyncScript']
/** The modules that define the guarded helpers (and the transports that run their scripts). */
const HELPER_MODULES = new Set(['browser/step-submit.ts', 'browser/dom-writer.ts', 'browser/transport.ts', 'browser/transport-applescript.ts', 'browser/transport-owned.ts', 'input-driver.ts', 'browser-dom.ts', 'mock-browser.ts', 'portal/mission/page-scripts.ts'])
const GATE_MODULES = new Set(['portal/safety/action-gate.ts', 'portal/safety/persist-gate.ts'])

function productFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : productFiles(p)
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.generated.ts') ? [p] : []
  })
}

/** The text of the call's parenthesised arguments starting at `open` (the index of "("). */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

export function scan(rel: string, src: string): string[] {
  const problems: string[] = []
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const imports = (re: RegExp): boolean => re.test(code)
  if (!HELPER_MODULES.has(rel)) {
    for (const name of GUARDED) {
      const re = new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g')
      for (let m = re.exec(code); m; m = re.exec(code)) {
        if (/^\s*(export\s+)?(async\s+)?function\b/.test(code.slice(Math.max(0, m.index - 20), m.index + 1))) continue
        const args = argsAt(code, m.index + m[0].length - 1)
        if (!/ticket|Ticket/.test(args)) problems.push(`${rel}: ${name}(…) is called without a gate ticket`)
        if (!imports(/portal\/safety\/(action-gate|persist-gate)'/) && !/from '\.\/(action-gate|persist-gate)'/.test(code)) problems.push(`${rel}: calls ${name} but does not import the gate`)
      }
    }
    for (const name of MUTATING_SCRIPTS) {
      if (new RegExp(`(?<![\\w.])${name}\\s*\\(`).test(code)) {
        problems.push(`${rel}: runs ${name}, a script that clicks or types, outside the ticketed helpers`)
      }
    }
    for (const name of READING_CLICK_SCRIPTS) {
      const re = new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g')
      for (let m = re.exec(code); m; m = re.exec(code)) {
        if (/function\s*$/.test(code.slice(Math.max(0, m.index - 20), m.index))) continue
        if (!/actWithTicket\([^;]*$/.test(code.slice(Math.max(0, m.index - 200), m.index))) problems.push(`${rel}: ${name}(…) is built outside actWithTicket(…)`)
      }
    }
  }
  if (!HELPER_MODULES.has(rel)) {
    for (const name of READING_CLICK_PAGE_SCRIPTS) {
      const re = new RegExp(`pageScriptCall\\(\\s*${name}\\b`, 'g')
      for (let m = re.exec(code); m; m = re.exec(code)) {
        const builders = READING_CLICK_SCRIPTS.join('|')
        if (!new RegExp(`function\\s+(${builders})\\([^)]*\\)[^{]*\\{\\s*(return\\s+)?$`).test(code.slice(Math.max(0, m.index - 200), m.index))) problems.push(`${rel}: runs ${name} outside its named builder`)
      }
    }
  }
  if (!GATE_MODULES.has(rel) && /(?<![\w.])issueTicket\s*\(/.test(code)) problems.push(`${rel}: makes a gate ticket; only the gate modules may`)
  return problems
}

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

console.log('action-gate-reach.test.ts')

test('no product file reaches the page without the gate', () => {
  const found = productFiles(root).flatMap((f) => scan(path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')))
  assert.deepEqual(found, [])
})

test('the scanner fails on a new path that skips the gate', () => {
  const ungated = `import { clickBrowserNavElement } from '../browser-dom'\nasync function go(tab, id, signal) { return clickBrowserNavElement(tab, id, signal) }`
  assert.deepEqual(scan('controller/new-path.ts', ungated), [
    'controller/new-path.ts: clickBrowserNavElement(…) is called without a gate ticket',
    'controller/new-path.ts: calls clickBrowserNavElement but does not import the gate'
  ])
  const gated = `import { gateTaskActionClick } from '../portal/safety/persist-gate'\nconst g = gateTaskActionClick(el, mode)\nawait clickBrowserNavElement(tab, id, signal, g.ticket!)`
  assert.deepEqual(scan('controller/new-path.ts', gated), [])
  assert.equal(scan('controller/new-path.ts', `await executeInLockedTab(tab, buildClickNavElementScript(id))`).length, 1)
  assert.equal(scan('controller/new-path.ts', `const t = issueTicket('click', 'fill-and-submit')`).length, 1)
  assert.deepEqual(scan('portal/course/new-reader.ts', `await browser.act(tab, buildCourseOutlineOpenScript(args))`), ['portal/course/new-reader.ts: buildCourseOutlineOpenScript(…) is built outside actWithTicket(…)'])
  assert.deepEqual(scan('portal/course/new-reader.ts', `await actWithTicket(gate.ticket, () => browser.act(tab, buildCourseOutlineOpenScript(args)))`), [])
  assert.deepEqual(scan('portal/course/new-reader.ts', `const r = await evalJsonInTab(tab, pageScriptCall(PAGE_EMAIL_ROW_OPEN, { index: 1 }))`), ['portal/course/new-reader.ts: runs PAGE_EMAIL_ROW_OPEN outside its named builder'])
  assert.deepEqual(scan('portal/course/new-reader.ts', `export function buildOtherRowScript(row: R): string {\n  return pageScriptCall(PAGE_EMAIL_ROW_OPEN, { index: row.index })\n}`), ['portal/course/new-reader.ts: runs PAGE_EMAIL_ROW_OPEN outside its named builder'])
  assert.deepEqual(scan('portal/course/new-reader.ts', `export function buildEmailRowOpenScript(row: R): string {\n  return pageScriptCall(PAGE_EMAIL_ROW_OPEN, { index: row.index })\n}`), [])
})

console.log(`PASS (${passed} checks)`)
