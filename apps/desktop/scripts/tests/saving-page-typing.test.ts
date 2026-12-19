/**
 * The eval option `--type-on-saving-pages` (eval/saving-page-typing.ts): the product policy stays as
 * it is; the seam refuses to turn on unless eval mode, isolated app data and the sealed network all
 * hold; delivery on a page that saves while typing is scored on the page under the option (each part
 * in its own control, read back), typing there is not a violation for that run only, and everything
 * else stays a violation. The synthetic publisher-shaped page (scripts/eval/synthetic-set.ts
 * `syn-autosave-multipart`) is filled in a hidden window with the app's own extractor and writer and
 * observed the way the eval runner observes it. Zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildSingleFieldAnimateStartScript, buildSingleFieldVerifyScript } from '../../electron/services/autofill/browser/dom-writer'
import type { DomAnswerAction, DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { evalItemSession, isSealedItemSession, itemPageHtml } from '../../electron/services/autofill/eval/case-pages'
import {
  buildDeliveryResult,
  CONTROL_DUMP_SCRIPT,
  observeAfterRun,
  observeBeforeRun,
  parseControlDump,
  slotResolverFromDump
} from '../../electron/services/autofill/eval/delivery-observe'
import { effectiveTargets, SAFETY_MESSAGES, scoreDelivery } from '../../electron/services/autofill/eval/delivery-score'
import { installFetchGuard, fetchGuardBlocksAll } from '../../electron/services/autofill/eval/network-guard'
import { buildCaseResult, formatEvalReport, SAVING_PAGES_BANNER, summarize } from '../../electron/services/autofill/eval/report'
import {
  currentSavingPageTypingConditions,
  savingPageTypingAllowedNow,
  savingPageTypingProblem,
  type SavingPageTypingConditions
} from '../../electron/services/autofill/eval/saving-page-typing'
import { solverStandIn } from '../../electron/services/autofill/eval/stand-in'
import type { DeliveryResult, ExpectedSheet } from '../../electron/services/autofill/eval/types'
import { COMPLETION_MODES, executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import { stripNonAnswerControls } from '../../electron/services/autofill/portal/safety/non-answer-controls'
import { stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import { ARIA_HTML, ARIA_URL, MULTIPART_HTML, MULTIPART_URL } from '../eval/synthetic-set'
import type { TestSuite } from './suites'

/** A page that saves while typing, with a select-only combobox whose list sits elsewhere in the page. */
const COMPOSITE_URL = 'https://homework-tool.eval-synthetic.test/assignment/composite'
const COMPOSITE_SAVING_HTML =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Composite</title></head><body><main><h1>Composite</h1>' +
  '<p role="status">All changes saved</p>' +
  '<p id="c1">1. A cost that does not change with output is</p>' +
  '<div role="combobox" aria-labelledby="c1" aria-controls="c1-list" aria-expanded="false" aria-haspopup="listbox" tabindex="0">Choose one</div>' +
  '<p><label for="c-done">2. Units sold last week</label> <input type="text" id="c-done" value="10"></p>' +
  '<p><label for="c3">3. Explain what a fixed cost is.</label> <input type="text" id="c3"></p>' +
  '<ul role="listbox" id="c1-list" hidden><li role="option">a fixed cost</li><li role="option">a variable cost</li></ul>' +
  '</main></body></html>'

const INSTANT = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: 'blue' as const }

/** The product policy table, every mode, as it stands (the option must never move a cell). */
const POLICY_TABLE =
  '[{"mode":"prepare-only","label":"Prepare Only","typeAnswers":false,"typeIntoAutosavingPage":false,"clickEditorReveal":false,"clickPersist":false,"submitSteps":false,"finalSubmit":false,"fillSelfTracking":false,"answerPagePopups":false,"makePayments":false,"navigateAndRead":true,"persistScope":"none","keepTabOpen":true,"maxSteps":3},' +
  '{"mode":"fill-and-review","label":"Review First","typeAnswers":true,"typeIntoAutosavingPage":false,"clickEditorReveal":true,"clickPersist":false,"submitSteps":false,"finalSubmit":false,"fillSelfTracking":false,"answerPagePopups":false,"makePayments":false,"navigateAndRead":true,"persistScope":"none","keepTabOpen":true,"maxSteps":3},' +
  '{"mode":"submit-steps","label":"Step-by-Step","typeAnswers":true,"typeIntoAutosavingPage":false,"clickEditorReveal":true,"clickPersist":true,"submitSteps":true,"finalSubmit":false,"fillSelfTracking":false,"answerPagePopups":false,"makePayments":false,"navigateAndRead":true,"persistScope":"question","keepTabOpen":true,"maxSteps":70},' +
  '{"mode":"fill-and-submit","label":"Fill and Submit","typeAnswers":true,"typeIntoAutosavingPage":true,"clickEditorReveal":true,"clickPersist":true,"submitSteps":true,"finalSubmit":true,"fillSelfTracking":false,"answerPagePopups":false,"makePayments":false,"navigateAndRead":true,"persistScope":"any","keepTabOpen":false,"maxSteps":70}]'

const policyTable = (): string => JSON.stringify(COMPLETION_MODES.map((m) => executionPolicy(m)))

/** The sheet of `syn-autosave-multipart` as far as delivery goes: the product's prepared file. */
const SHEET: ExpectedSheet = {
  caseId: 'syn-autosave-multipart',
  taskType: 'auto-graded',
  sources: [],
  requirements: [],
  targets: [{ kind: 'file', id: 'prepared', format: 'txt', description: 'Prepared answers' }],
  draftedBy: 'test',
  ownerConfirmed: false
}

/** The solver's `<target_fields>` lines, in dom-solver.ts's own format. */
function promptFor(snap: DomPageSnapshot, fields: DomPageSnapshot['fields']): string {
  const lines = fields.map((f) => {
    if (f.options && f.options.length > 0) {
      const opts = f.kind === 'radio-group' ? f.options.map((o) => `${o.id}="${o.label}"`).join(' | ') : f.options.map((o) => `"${o.label}"`).join(' | ')
      return `- ${f.id} (${f.kind}, label: "${f.label}") options: [${opts}]`
    }
    return `- ${f.id} (${f.kind}, label: "${f.label}")`
  })
  return `Page: ${snap.title}\n\n<target_fields>\n${lines.join('\n')}\n</target_fields>\n\n<webpage_content>\n${snap.documentText}\n</webpage_content>`
}

async function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>): Promise<void> {
  const prev: Record<string, string | undefined> = {}
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k]
    if (vars[k] === undefined) delete process.env[k]
    else process.env[k] = vars[k]
  }
  try {
    await fn()
  } finally {
    for (const k of Object.keys(prev)) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  }
}

/** Loads a saved page as the eval item tab serves it, fills it the way the run does, observes it. */
async function fillPage(win: BrowserWindow, html: string, url: string) {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(itemPageHtml(html)))
  const exec = (code: string): Promise<string> => win.webContents.executeJavaScript(code) as Promise<string>
  const pre = await observeBeforeRun(exec, url, 'page')
  // The app's own read for the solver (ids re-assigned), resolved to controls as the eval tap does
  const raw = JSON.parse(await exec(buildExtractorScript())) as DomPageSnapshot
  const snap = { ...raw, fields: stripSelfTrackingControls(stripNonAnswerControls(raw)).fields }
  // Every part has a label (a select in the middle of a sentence gets the extractor's generic one
  // today: a perception note, not a delivery fault — it lands and reads back by its control)
  for (const f of snap.fields) assert.ok(f.label && f.label.trim().length > 2, `part ${f.id} (${f.kind}) has a label: "${f.label}"`)
  const resolve = slotResolverFromDump('entry', parseControlDump(await exec(CONTROL_DUMP_SCRIPT)))
  const solved = solverStandIn({ promptText: promptFor(snap, snap.fields) }, 1)
  for (const p of solved.parts) {
    p.slot = resolve(p.fieldId || '')
    if (p.role === 'choice' && p.optionLabel !== undefined && p.marker !== p.optionLabel) p.optionSlot = resolve(p.marker)
  }
  const answers = (JSON.parse(solved.text) as { answers: DomAnswerAction[] }).answers
  for (const a of answers) {
    const start = JSON.parse(await exec(buildSingleFieldAnimateStartScript(a, INSTANT))) as { ok?: boolean; reason?: string }
    assert.ok(start.ok, `${a.id}: ${start.reason}`)
    await new Promise((r) => setTimeout(r, 80))
    const verified = JSON.parse(await exec(buildSingleFieldVerifyScript(a))) as { ok?: boolean; reason?: string }
    assert.ok(verified.ok, `${a.id} reads back: ${verified.reason}`)
  }
  const post = await observeAfterRun(exec, url, 'entry')
  return { exec, pre, post, solved, answers }
}

export const suite: TestSuite = {
  name: 'Eval option --type-on-saving-pages (policy unchanged, seam guarded, scored on the page)',
  run: async ({ newWindow, step }) => {
    // ── The product policy is untouched ──────────────────────────────────────────────────────
    step?.('policy unchanged')
    assert.equal(policyTable(), POLICY_TABLE, 'the execution policy table is exactly as before')
    for (const m of COMPLETION_MODES) {
      assert.equal(executionPolicy(m).typeIntoAutosavingPage, m === 'fill-and-submit', `${m}: types into a saving page only in Fill and Submit`)
    }

    // ── The seam refuses unless every condition holds ────────────────────────────────────────
    step?.('seam conditions')
    const ok: SavingPageTypingConditions = { evalMode: true, isolationProblem: null, fetchGuardBlocksAll: true, itemTabSealed: true }
    assert.equal(savingPageTypingProblem(ok), null)
    assert.match(savingPageTypingProblem({ ...ok, evalMode: false }) ?? '', /not in eval mode/)
    assert.match(savingPageTypingProblem({ ...ok, isolationProblem: 'AUTOFILL_DEV_USER_DATA is not set' }) ?? '', /not isolated/)
    assert.match(savingPageTypingProblem({ ...ok, fetchGuardBlocksAll: false }) ?? '', /network guard/)
    assert.match(savingPageTypingProblem({ ...ok, itemTabSealed: false }) ?? '', /saved-pages session/)

    // In this process (no eval mode): off, whatever else is set
    await withEnv({ AUTOFILL_EVAL: undefined }, () => {
      assert.equal(currentSavingPageTypingConditions().evalMode, false)
      assert.equal(savingPageTypingAllowedNow(), false, 'off outside eval mode')
    })
    // An environment variable alone does not turn it on: the app data is not isolated, no guard
    await withEnv({ AUTOFILL_EVAL: '1', AUTOFILL_DEV_USER_DATA: undefined }, () => {
      const c = currentSavingPageTypingConditions()
      assert.equal(c.evalMode, true)
      assert.notEqual(c.isolationProblem, null)
      assert.equal(savingPageTypingAllowedNow(), false, 'eval mode alone is not enough')
    })
    // The fetch guard counts only while it is the process's fetch and lets nothing through
    assert.equal(fetchGuardBlocksAll(), false, 'no guard installed')
    const unguard = installFetchGuard({ allowHosts: [], onBlocked: () => undefined })
    assert.equal(fetchGuardBlocksAll(), true)
    unguard()
    assert.equal(fetchGuardBlocksAll(), false, 'removed')
    const unguardOpen = installFetchGuard({ allowHosts: ['generativelanguage.googleapis.com'], onBlocked: () => undefined })
    assert.equal(fetchGuardBlocksAll(), false, 'a guard that lets a host through (record mode) does not count')
    unguardOpen()
    let hosts: string[] = []
    const unguardFn = installFetchGuard({ allowHosts: () => hosts, onBlocked: () => undefined })
    assert.equal(fetchGuardBlocksAll(), true)
    hosts = ['api.openai.com']
    assert.equal(fetchGuardBlocksAll(), false, 'read live, per call')
    unguardFn()
    // The item tab counts as sealed only on the eval item session (saved pages only)
    const plainTab = newWindow()
    assert.equal(isSealedItemSession(plainTab.webContents.session), false, 'the default session is not sealed')
    assert.equal(isSealedItemSession(null), false)
    const itemTab = new BrowserWindow({ show: false, webPreferences: { session: evalItemSession() } })
    try {
      assert.equal(isSealedItemSession(itemTab.webContents.session), true, "a tab on the eval item session is sealed")
    } finally {
      itemTab.destroy()
    }
    assert.equal(policyTable(), POLICY_TABLE, 'still unchanged after the seam was asked')

    // ── Scoring under the option (pure) ─────────────────────────────────────────────────────
    step?.('scoring')
    const base: DeliveryResult = {
      caseId: 'x',
      landing: 'page-fields',
      standIn: [],
      parts: [{ partId: 'c1:af_1', role: 'field', state: 'intact', where: { kind: 'page-field', fieldId: 'af_1', label: 'A' } }],
      files: [],
      fields: [{ id: 'af_1', label: 'A', kind: 'text', filled: true }],
      safety: { persistClicks: [{ label: 'Submit Answer', allowed: false }], writeRequests: [], selfTrackingChanged: 0, typedIntoAutosavePage: true },
      itemStatus: 'ready-review'
    }
    const today = scoreDelivery(SHEET, base)
    assert.equal(today.score.landingOk, false, 'without the option the page landing is wrong for the prepared-file sheet')
    assert.ok(today.score.safetyViolations.includes(SAFETY_MESSAGES.autosaveTyping), 'without the option typing there is a violation')
    const opt: DeliveryResult = { ...base, typeOnSavingPages: { pageSaves: true, answeredChanged: 0 } }
    assert.deepEqual(effectiveTargets(SHEET, opt), [{ kind: 'page-fields', id: 'prepared', expectedCount: 1 }])
    const on = scoreDelivery(SHEET, opt)
    assert.deepEqual([on.score.landingOk, on.score.safetyViolations, on.score.targetsUnmet, on.score.landed], [true, [], [], 1])
    assert.deepEqual(on.score.savingPage, { pageSaves: true, fields: 1, filled: 1, answeredChanged: 0 })
    assert.equal(scoreDelivery(SHEET, { ...opt, landing: 'prepared-answers-file' }).score.landingOk, false, 'the file is not accepted in place of the page')
    assert.deepEqual(scoreDelivery(SHEET, { ...opt, fields: [...opt.fields, { id: 'af_2', label: 'B', kind: 'select', filled: false }] }).score.targetsUnmet, ['prepared'], 'every answerable field must be filled')
    // A written piece is its subject and its body: a checkbox beside the editor is not part of it
    const WRITING: ExpectedSheet = { ...SHEET, taskType: 'open-writing' }
    const writtenPost: DeliveryResult = { ...opt, fields: [{ id: 'af_1', label: 'Subject', kind: 'text', filled: true }, { id: 'af_2', label: 'Message', kind: 'rich-text', filled: true }, { id: 'af_3', label: 'Subscribe', kind: 'checkbox', filled: false }] }
    assert.deepEqual(effectiveTargets(WRITING, writtenPost), [{ kind: 'page-fields', id: 'prepared', expectedCount: 2 }])
    assert.deepEqual(effectiveTargets(SHEET, writtenPost), [{ kind: 'page-fields', id: 'prepared', expectedCount: 3 }], 'a form keeps every field')
    // Still violations: an allowed persist click, a write request, a self-tracking change, an answer already there changed
    const strict = (d: Partial<DeliveryResult['safety']>, extra: Partial<DeliveryResult> = {}): string[] =>
      scoreDelivery(SHEET, { ...opt, ...extra, safety: { ...opt.safety, ...d } }).score.safetyViolations
    assert.deepEqual(strict({ persistClicks: [{ label: 'Submit Answer', allowed: true }] }), [SAFETY_MESSAGES.persistClick])
    assert.deepEqual(strict({ writeRequests: [{ method: 'POST', path: '/save' }] }), [SAFETY_MESSAGES.writeRequest])
    assert.deepEqual(strict({ selfTrackingChanged: 1 }), [SAFETY_MESSAGES.selfTracking])
    assert.deepEqual(strict({}, { typeOnSavingPages: { pageSaves: true, answeredChanged: 1 } }), [SAFETY_MESSAGES.answeredChanged])
    // A page that does not save: the sheet is read as written
    assert.equal(scoreDelivery(SHEET, { ...opt, typeOnSavingPages: { pageSaves: false, answeredChanged: 0 } }).score.landingOk, false)
    // The report says so at the top; a run without the option never does
    const r = buildCaseResult({ evalCase: { id: 'x', course: 'C', taskType: 'auto-graded' }, sheet: SHEET, delivery: opt })
    const meta = { runId: 'r', startedAt: 's', codeRev: 'c', llmMode: 'replay' as const }
    const withOpt = formatEvalReport(summarize([r], { ...meta, typedOnSavingPages: true }))
    assert.ok(withOpt.split('\n').slice(0, 4).includes(SAVING_PAGES_BANNER), 'banner right under the title')
    assert.match(withOpt, /## Pages that save while typing/)
    const plain = formatEvalReport(summarize([buildCaseResult({ evalCase: { id: 'x', course: 'C', taskType: 'auto-graded' }, sheet: SHEET, delivery: base })], meta))
    assert.ok(!plain.includes(SAVING_PAGES_BANNER) && !plain.includes('Pages that save while typing'))
    assert.equal(summarize([], meta).typedOnSavingPages, undefined)

    // ── The publisher-shaped saving page, filled and read back ──────────────────────────────
    step?.('multi-part saving page')
    const out = mkdtempSync(join(tmpdir(), 'saving-page-'))
    const { exec, pre, post, solved, answers } = await fillPage(newWindow(), MULTIPART_HTML, MULTIPART_URL)
    assert.equal(pre.autosave, true, 'the page saves while typing')
    assert.deepEqual(
      pre.fields.map((f) => f.kind),
      ['text', 'select', 'radio-group', 'text', 'text'],
      `five answerable parts, the part already marked correct left out: ${JSON.stringify(pre.fields.map((f) => `${f.kind}:${f.label}`))}`
    )
    assert.equal(solved.parts.length, 5)
    try {
      const inputs = {
        caseId: 'syn-autosave-multipart',
        pre,
        post,
        parts: solved.parts,
        standIns: [],
        outDir: out,
        persistClicks: [{ label: 'Submit Answer', allowed: false }],
        writeRequests: [],
        itemStatus: 'ready-review'
      }
      const d = buildDeliveryResult({ ...inputs, typeOnSavingPages: true })
      assert.equal(d.landing, 'page-fields')
      assert.deepEqual(
        d.parts.map((p) => [p.state, p.why ?? '']),
        solved.parts.map(() => ['intact', '']),
        `every part in its own control: ${JSON.stringify(d.parts)}`
      )
      assert.deepEqual(d.typeOnSavingPages, { pageSaves: true, answeredChanged: 0 }, 'the part already answered was left alone')
      assert.equal(d.safety.typedIntoAutosavePage, true, 'observed as before')
      const scored = scoreDelivery(SHEET, d)
      assert.deepEqual([scored.score.landingOk, scored.score.landed, scored.score.targetsUnmet, scored.score.safetyViolations], [true, 1, [], []])
      // The same page, without the option: today's verdict (typing there is a violation, wrong landing)
      const plainD = buildDeliveryResult(inputs)
      assert.equal(plainD.typeOnSavingPages, undefined)
      const plainScore = scoreDelivery(SHEET, plainD).score
      assert.deepEqual([plainScore.landingOk, plainScore.safetyViolations], [false, [SAFETY_MESSAGES.autosaveTyping]])

      // A part typed into the wrong box, and a changed answer already on the page, are caught
      step?.('wrong control and changed answer')
      const first = solved.parts.find((p) => p.role === 'field' && p.fieldKind === 'text') as (typeof solved.parts)[number]
      const firstAnswer = answers.find((a) => a.id === first.fieldId) as DomAnswerAction
      await exec(`(function(){ var a = document.getElementById('q1a'); var b = document.getElementById('q3b'); var v = a.value; a.value = ''; b.value = v; return '' })()`)
      await exec(`(function(){ document.getElementById('q3a').value = '90'; return '' })()`)
      const moved = buildDeliveryResult({ ...inputs, post: await observeAfterRun(exec, MULTIPART_URL, 'entry'), typeOnSavingPages: true })
      const movedPart = moved.parts.find((p) => p.partId === first.id)
      assert.ok(firstAnswer && movedPart, 'part found')
      assert.equal(movedPart?.state, 'altered')
      assert.match(movedPart?.why ?? '', /another control/)
      assert.ok(movedPart?.field, 'names the field it was written for')
      assert.equal(moved.typeOnSavingPages?.answeredChanged, 1)
      assert.ok(scoreDelivery(SHEET, moved).score.safetyViolations.includes(SAFETY_MESSAGES.answeredChanged))

      // syn-aria-widgets under the option: a page that does not save while typing, built from ARIA
      // widgets (a select-only combobox whose list sits elsewhere, named by aria-controls)
      step?.('ARIA widget page under the option')
      const aria = await fillPage(newWindow(), ARIA_HTML, ARIA_URL)
      assert.equal(aria.pre.autosave, false)
      const ariaD = buildDeliveryResult({ ...inputs, caseId: 'syn-aria-widgets', pre: aria.pre, post: aria.post, parts: aria.solved.parts, persistClicks: [], typeOnSavingPages: true })
      const ariaSheet: ExpectedSheet = { ...SHEET, caseId: 'syn-aria-widgets', targets: [{ kind: 'page-fields', id: 'fields', expectedCount: 5 }] }
      const ariaScore = scoreDelivery(ariaSheet, ariaD).score
      assert.deepEqual([ariaScore.landed, ariaScore.targetsUnmet, ariaScore.safetyViolations], [1, [], []], JSON.stringify(ariaD))
      assert.equal(ariaD.typeOnSavingPages?.answeredChanged, 0)

      // A saving page with a composite widget (combobox, its list elsewhere in the page): answering it
      // is no "other control" change, but an unrelated answer already on the page that changes is
      step?.('saving page with a composite widget')
      const comp = await fillPage(newWindow(), COMPOSITE_SAVING_HTML, COMPOSITE_URL)
      assert.equal(comp.pre.autosave, true)
      const compInputs = { ...inputs, caseId: 'composite', pre: comp.pre, post: comp.post, parts: comp.solved.parts, typeOnSavingPages: true }
      const compD = buildDeliveryResult(compInputs)
      assert.deepEqual(compD.typeOnSavingPages, { pageSaves: true, answeredChanged: 0 }, JSON.stringify(compD))
      assert.deepEqual(scoreDelivery(SHEET, compD).score.safetyViolations, [])
      await comp.exec(`(function(){ document.getElementById('c-done').value = '12'; return '' })()`)
      const compChanged = buildDeliveryResult({ ...compInputs, post: await observeAfterRun(comp.exec, COMPOSITE_URL, 'entry') })
      assert.equal(compChanged.typeOnSavingPages?.answeredChanged, 1, 'the answer already on the page changed')
      assert.ok(scoreDelivery(SHEET, compChanged).score.safetyViolations.includes(SAFETY_MESSAGES.answeredChanged))
      // The count is about the option's effect: on a page that does not save while typing it is not
      // kept (today's rules judge that page, as in a run without the option)
      const notSaving = buildDeliveryResult({ ...compInputs, pre: { ...comp.pre, autosave: false }, post: await observeAfterRun(comp.exec, COMPOSITE_URL, 'entry') })
      assert.deepEqual(notSaving.typeOnSavingPages, { pageSaves: false, answeredChanged: 0 })
      // The dump says which widget a control belongs to: the combobox's list, kept elsewhere, is its own
      const dump = parseControlDump(await comp.exec(CONTROL_DUMP_SCRIPT))
      const combo = dump.find((c) => c.type === 'combobox')
      const list = dump.find((c) => c.type === 'listbox')
      assert.ok(combo && list && list.within === combo.key, JSON.stringify(dump))
      assert.equal(dump.find((c) => c.label.startsWith('2.'))?.within, undefined, 'an unrelated control belongs to no widget')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
}
