/**
 * Walk-safety regression tests:
 *  1. `gateTaskActionClick` refuses unlisted/stale element IDs in every mode and enforces policy.
 *  2. `resolveReloadedNavElement` never reuses a stale `E#` after page reload.
 *  3. `gateReadingWalkClick` / `gateReadingWalkAddress` block item-commands, editor reveals,
 *     and state-changing URLs during read-only portal walks.
 *  4. Static audit: every click call site in `controller.ts` is preceded by a click gate.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  gateReadingWalkAddress,
  gateReadingWalkClick,
  gateTaskActionClick,
  resolveReloadedNavElement
} from '../../electron/services/autofill/portal/safety/persist-gate'
import type { UniversalNavElement } from '../../electron/services/autofill/portal/types'

function el(overrides: Partial<UniversalNavElement>): UniversalNavElement {
  return {
    id: 'E1',
    tag: 'button',
    role: 'button',
    label: 'Open Course',
    context: '',
    ...overrides
  }
}

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

console.log('walk-safety.test.ts')

test('gateTaskActionClick refuses missing/unlisted element in every mode', () => {
  for (const mode of ['prepare-only', 'fill-and-review', 'fill-and-submit'] as const) {
    const d1 = gateTaskActionClick(undefined, mode)
    assert.equal(d1.allowed, false, `mode=${mode} must block undefined element`)
    assert.equal(d1.effect, 'unknown')

    const d2 = gateTaskActionClick(null, mode)
    assert.equal(d2.allowed, false, `mode=${mode} must block null element`)
  }
})

test('gateTaskActionClick blocks item-command Dismiss controls in review & prepare modes', () => {
  const dismissEn = el({ id: 'E7', label: 'Dismiss Essay 1', evidence: 'item-command' })
  const dismissAr = el({ id: 'E8', label: 'تجاهل الواجب الأول', evidence: 'item-command' })
  for (const target of [dismissEn, dismissAr]) {
    assert.equal(gateTaskActionClick(target, 'fill-and-review').allowed, false)
    assert.equal(gateTaskActionClick(target, 'prepare-only').allowed, false)
    assert.equal(gateReadingWalkClick(target).allowed, false)
  }
})

test('gateTaskActionClick enforces editor-reveal policy (Prepare Only blocks, Review First allows)', () => {
  const replyBtn = el({ id: 'E4', label: 'Reply to Thread' })
  assert.equal(gateTaskActionClick(replyBtn, 'prepare-only').allowed, false)
  assert.equal(gateTaskActionClick(replyBtn, 'fill-and-review').allowed, true)
  assert.equal(gateReadingWalkClick(replyBtn).allowed, false)
})

test('resolveReloadedNavElement never reuses a stale E# after reload when DOM shifted', () => {
  const freshMap = {
    elements: [
      el({ id: 'E3', label: 'Dismiss Midterm Paper', evidence: 'item-command' }),
      el({ id: 'E9', tag: 'a', role: 'link', label: 'HIST 201 — Modern History', href: 'https://lms.edu/courses/201' })
    ]
  }
  // Same page (not reloaded): exact ID match works
  const samePage = resolveReloadedNavElement(freshMap, { elementId: 'E9', label: 'HIST 201' }, false)
  assert.equal(samePage?.id, 'E9')

  // Reloaded page: old E3 is now a Dismiss button; label matches E9 instead
  const shifted = resolveReloadedNavElement(freshMap, { elementId: 'E3', label: 'HIST 201' }, true)
  assert.equal(shifted?.id, 'E9')

  // Reloaded page where original label vanished: returns null rather than clicking stale E3
  const vanished = resolveReloadedNavElement(freshMap, { elementId: 'E3', label: 'CHEM 101' }, true)
  assert.equal(vanished, null)
})

test('resolveReloadedNavElement refuses ambiguous partial matches after reload', () => {
  const freshMap = {
    elements: [
      el({ id: 'E1', tag: 'a', role: 'link', label: 'Module 1 Readings' }),
      el({ id: 'E2', tag: 'a', role: 'link', label: 'Module 1 Quiz' })
    ]
  }
  assert.equal(resolveReloadedNavElement(freshMap, { elementId: 'E1', label: 'Module 1' }, true), null)
  assert.equal(resolveReloadedNavElement(freshMap, { elementId: 'E1', label: 'Module 1 Readings' }, true)?.id, 'E1')
})

test('gateReadingWalkAddress allows benign course URLs and blocks sign-out', () => {
  assert.equal(gateReadingWalkAddress('https://lms.edu/courses/101/modules').allowed, true)
  assert.equal(gateReadingWalkAddress('https://lms.edu/logout').allowed, false)
})

test('static audit: every clickBrowserNavElement / clickAndFollowNewTab call in controller modules sits behind a gate', () => {
  const autofillDir = path.resolve(__dirname, '../../electron/services/autofill')
  const controllerDir = path.join(autofillDir, 'controller')
  const files = [
    path.join(autofillDir, 'controller.ts'),
    ...(fs.existsSync(controllerDir)
      ? fs.readdirSync(controllerDir).filter((f) => f.endsWith('.ts')).map((f) => path.join(controllerDir, f))
      : [])
  ]
  const callRe = /\b(clickBrowserNavElement|clickAndFollowNewTab)\s*\(/
  const gateRe = /\b(gateReadingWalkClick|gateTaskActionClick|gateControlClick)\s*\(/

  const ungated: string[] = []
  for (const filePath of files) {
    const label = path.relative(autofillDir, filePath)
    const lines = fs.readFileSync(filePath, 'utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!callRe.test(line)) continue
      if (/^\s*import\b/.test(line) || /^\s*\/\//.test(line)) continue
      // Check a window around the call site (capture helper defines clickNow above its gated caller)
      const windowStart = Math.max(0, i - 25)
      const windowEnd = Math.min(lines.length, i + 20)
      const snippet = lines.slice(windowStart, windowEnd).join('\n')
      if (!gateRe.test(snippet)) {
        ungated.push(`${label}:${i + 1}: ${line.trim()}`)
      }
    }
  }
  assert.deepEqual(ungated, [], `Found ungated click calls:\n${ungated.join('\n')}`)
})

console.log(`PASS (${passed} checks)`)
