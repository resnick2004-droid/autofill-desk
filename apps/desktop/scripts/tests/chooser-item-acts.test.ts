/**
 * A writing editor the task chooser opens, captured and replayed (docs/quality/process.md §0):
 * the capture request carries the hand-in (bench/course-capture.ts `capturedHandIn`, eval
 * `handInOfCapture`); the capture asks the chooser as the product does, presses its pick exactly when
 * a Review first run would (the gate at stage `writing-chooser`, which lets the pick open the editor
 * though no rule places the control), and keeps the click only when a place to write appeared
 * (bench/item-act-chooser.ts), marking the saved act `by: 'task-chooser'`; the eval's stand-in for
 * the chooser clicks that saved control, and only then (eval/llm-tap.ts `savedChooserClick`,
 * eval/case-pages.ts `chooserPickFromCapture`).
 * Fakes only; zero network: a fetch spy fails the suite if anything reaches `globalThis.fetch`.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capturedHandIn, CourseCaptureStore, type ItemActControl } from '../../electron/services/autofill/bench/course-capture'
import { openEditorByChooserForCapture, type ChooserOpenOps } from '../../electron/services/autofill/bench/item-act-chooser'
import type { DomFieldDescriptor, DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { handInOfCapture } from '../../electron/services/autofill/eval/case-hand-in'
import { chooserPickFromCapture } from '../../electron/services/autofill/eval/case-pages'
import { createEvalTap } from '../../electron/services/autofill/eval/llm-tap'
import { neutralResponseText } from '../../electron/services/autofill/eval/stand-in'
import type { EvalCase } from '../../electron/services/autofill/eval/types'
import { setLlmInterceptor, type LlmJsonRequest } from '../../electron/services/autofill/llm-router'
import { decideUniversalTaskStep, isOpenWritingEditorStep, taskStepElementIds } from '../../electron/services/autofill/portal-autopilot'
import { gateTaskActionClick, WRITING_CHOOSER_STAGE } from '../../electron/services/autofill/portal/safety/persist-gate'
import type { UniversalActionMap, UniversalNavElement } from '../../electron/services/autofill/portal/types'
import { detectOpenWritingTask, openWritingEditorGoal, waitForOpenedWritingBox } from '../../electron/services/autofill/portal/writing/open-writing'
import type { TestSuite } from './suites'

const KEY = 'AIzaEVAL-placeholder-key-not-real'
const PAGE = 'https://lms.chooser-test.invalid/course/x/tasks/7'

const el = (id: string, label: string, extra: Partial<UniversalNavElement> = {}): UniversalNavElement => ({ id, role: 'button', label, href: '', context: '', ...extra })
const map = (elements: UniversalNavElement[]): UniversalActionMap => ({ url: PAGE, title: 'Tarea 7', pageSummary: 'Instrucciones de la tarea.', elements, safetyFlag: null })
const box = (id: string, kind: DomFieldDescriptor['kind'] = 'contenteditable'): DomFieldDescriptor => ({ id, kind, label: 'Texto' }) as DomFieldDescriptor
const snap = (fields: DomFieldDescriptor[]): DomPageSnapshot => ({ target: { windowId: 1, tabId: 1 }, url: PAGE, title: 'Tarea 7', documentText: '', fields }) as unknown as DomPageSnapshot

const TASK = detectOpenWritingTask({ title: 'Semana 7', itemType: 'Assignment', handIn: ['text'] })
const MAP = map([el('E1', 'Inicio del curso', { role: 'link', href: 'https://lms.chooser-test.invalid/course/x' }), el('E2', 'Comenzar la tarea', { evidence: 'disclosure' }), el('E5', 'Comenzar la tarea'), el('E3', 'Enviar', { postsAnswers: true }), el('E4', 'Pagar la matrícula', { paymentForm: true })])

/**
 * Fake capture operations: the chooser answers `pick`; the page shows `after` once clicked. The click
 * passes the real gate at the stage it is asked at, as the capture's click does (bench-and-refine.ts).
 */
function fakeOps(pick: { action: 'click' | 'done' | 'flag'; elementId?: string }, opts: { ai?: boolean; after?: DomFieldDescriptor[]; describe?: ItemActControl | null } = {}) {
  const calls = { decide: [] as Array<Parameters<ChooserOpenOps['decide']>[0]>, clicks: [] as Array<{ id: string; control: ItemActControl; stage: string }>, recaptures: 0 }
  let clicked = false
  const ops: ChooserOpenOps = {
    ai: opts.ai ?? true,
    task: TASK,
    before: [],
    captureActionMap: async () => MAP,
    decide: async (p) => {
      calls.decide.push(p)
      return { ...pick, reason: 'fake chooser' }
    },
    describe: async (id) => (opts.describe !== undefined ? opts.describe : { label: MAP.elements.find((e) => e.id === id)?.label ?? '', tag: 'button' }),
    click: async (id, control, stage) => {
      calls.clicks.push({ id, control, stage })
      if (!gateTaskActionClick(MAP.elements.find((e) => e.id === id), 'fill-and-review', { path: 'test', stage }).allowed) return { ok: false }
      clicked = true
      return { ok: true }
    },
    recapture: async () => {
      calls.recaptures += 1
      return snap(clicked ? opts.after ?? [box('b1')] : [])
    },
    wait: async () => undefined
  }
  return { ops, calls }
}

export const suite: TestSuite = {
  name: 'Chooser-opened editors (hand-in carried, capture mirrors the chooser, eval stand-in clicks the saved pick)',
  async run(ctx) {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new Error('network is not allowed in this suite')
    }) as typeof fetch
    const tmp = mkdtempSync(join(tmpdir(), 'chooser-acts-'))
    try {
      // ── 1. The capture request's hand-in ──
      ctx.step?.('hand-in carried')
      assert.deepEqual(capturedHandIn({ handIn: ['text', 'text', 'bogus', 7, 'file'], handInFileTypes: ['.PDF', 'docx', 'x y'] }), { handIn: ['text', 'file'], handInFileTypes: ['pdf', 'docx'] })
      assert.deepEqual(capturedHandIn({ handIn: 'text' }), {}, 'not a list: nothing')
      assert.deepEqual(capturedHandIn({ handInFileTypes: ['pdf'] }), {}, 'file types alone say nothing')
      assert.deepEqual(capturedHandIn({}), {})
      const capDir = join(tmp, 'cap')
      const s1 = new CourseCaptureStore(capDir, {
        course: 'C',
        courseUrl: 'https://lms.chooser-test.invalid/course/x',
        assignments: [
          { id: 't7', title: 'Semana 7', url: PAGE, isDeliverable: false, ...capturedHandIn({ handIn: ['text'] }) },
          { id: 't8', title: 'Semana 8', url: `${PAGE}8`, isDeliverable: false }
        ]
      })
      s1.save()
      const s2 = new CourseCaptureStore(capDir)
      const capCase = (assignmentId: string): Pick<EvalCase, 'pages'> => ({ pages: { kind: 'course-capture', dir: capDir, assignmentId, scope: `ai:${assignmentId}` } })
      assert.deepEqual(handInOfCapture(capCase('t7'), s2), { handIn: ['text'] }, 'the eval case carries the capture’s hand-in')
      assert.deepEqual(handInOfCapture(capCase('t8'), s2), {}, 'an assignment with none: none (older captures read unchanged)')
      assert.deepEqual(handInOfCapture({ pages: { kind: 'corpus', entryPage: 'x/page.json' } }, s2), {}, 'a corpus case: none')
      // The capture decides the kind of task with it, as the product does
      assert.equal(detectOpenWritingTask({ title: 'Semana 7', itemType: 'Assignment' }).isWriting, false)
      assert.equal(TASK.isWriting && TASK.kind, 'response')

      // ── 2. Shared with the product: the goal and the outcome judge ──
      ctx.step?.('goal and outcome judge')
      assert.deepEqual(openWritingEditorGoal(TASK), { kind: 'open-writing-editor', writingNoun: 'written response' })
      let reads = 0
      assert.equal(await waitForOpenedWritingBox([], { recapture: async () => snap(++reads >= 3 ? [box('b')] : []), wait: async () => undefined }), true, 'a box drawn late counts')
      assert.equal(reads, 3)
      reads = 0
      assert.equal(await waitForOpenedWritingBox([box('a')], { recapture: async () => snap([box('a2')]), wait: async () => (void reads++) }), false, 'the same number of boxes: nothing opened')
      assert.equal(reads, 5, 'six reads, five waits')
      assert.equal(await waitForOpenedWritingBox([], { recapture: async () => Promise.reject(new Error('gone')), wait: async () => undefined }), false, 'an unreadable page: not opened')

      // ── 3. The capture's chooser path ──
      ctx.step?.('capture: chooser click gated and judged')
      {
        const { ops, calls } = fakeOps({ action: 'click', elementId: 'E2' })
        const res = await openEditorByChooserForCapture(ops)
        assert.equal(res.outcome, 'opened')
        assert.deepEqual(res.control, { label: 'Comenzar la tarea', tag: 'button' })
        assert.equal(calls.decide.length, 1)
        assert.deepEqual(calls.decide[0].goal, { kind: 'open-writing-editor', writingNoun: 'written response' }, 'the product’s goal')
        assert.equal(calls.decide[0].unansweredCount, 0)
        assert.deepEqual(calls.clicks.map((c) => [c.id, c.stage]), [['E2', WRITING_CHOOSER_STAGE]])
      }
      {
        // A plain button no rule or page structure places (Canvas's "Start Assignment"): a Review first
        // run presses it only as the chooser's pick for opening the editor, so the capture does too
        const E5 = MAP.elements.find((e) => e.id === 'E5')
        assert.equal(gateTaskActionClick(E5, 'fill-and-review', { path: 'test', stage: 'before-solve' }).allowed, false, 'at any other stage Review first leaves it to the student')
        const { ops, calls } = fakeOps({ action: 'click', elementId: 'E5' })
        const res = await openEditorByChooserForCapture(ops)
        assert.equal(res.outcome, 'opened', res.reason)
        assert.deepEqual(res.control, { label: 'Comenzar la tarea', tag: 'button' })
        assert.deepEqual(calls.clicks.map((c) => [c.id, c.stage]), [['E5', WRITING_CHOOSER_STAGE]], 'clicked at the chooser’s stage')
      }
      for (const [why, pick] of [
        ['a control that sends answers', 'E3'],
        ['a control in a payment form', 'E4'],
        ['an element the map does not hold', 'E9']
      ] as const) {
        const { ops, calls } = fakeOps({ action: 'click', elementId: pick })
        const res = await openEditorByChooserForCapture(ops)
        assert.equal(res.outcome, 'gate-stop', why)
        assert.equal(calls.clicks.length, 0, `${why}: nothing clicked`)
      }
      // The rule, pick by pick: the capture presses the chooser's pick exactly when a Review first run
      // would (mission-runner.ts asks the same gate at the same stage for this pick)
      for (const id of [...MAP.elements.map((e) => e.id), 'E9']) {
        const runPresses = gateTaskActionClick(MAP.elements.find((e) => e.id === id), 'fill-and-review', { path: 'test', stage: WRITING_CHOOSER_STAGE }).allowed
        const { ops, calls } = fakeOps({ action: 'click', elementId: id })
        const res = await openEditorByChooserForCapture(ops)
        assert.equal(calls.clicks.length === 1 && res.outcome === 'opened', runPresses, `${id}: ${res.reason}`)
      }
      {
        const { ops, calls } = fakeOps({ action: 'click', elementId: 'E2' }, { describe: null })
        assert.equal((await openEditorByChooserForCapture(ops)).outcome, 'gate-stop', 'a control the page cannot describe')
        assert.equal(calls.clicks.length, 0)
      }
      {
        const { ops, calls } = fakeOps({ action: 'done' })
        assert.equal((await openEditorByChooserForCapture(ops)).outcome, 'no-pick')
        assert.equal(calls.clicks.length, 0)
      }
      {
        const { ops, calls } = fakeOps({ action: 'click', elementId: 'E2' }, { after: [] })
        const res = await openEditorByChooserForCapture(ops)
        assert.equal(res.outcome, 'not-opened', 'judged by outcome: no new box, nothing to save')
        assert.equal(calls.clicks.length, 1)
      }
      {
        const { ops, calls } = fakeOps({ action: 'click', elementId: 'E2' }, { ai: false })
        assert.equal((await openEditorByChooserForCapture(ops)).outcome, 'not-asked', 'ai: false behaves as before')
        assert.equal(calls.decide.length + calls.clicks.length + calls.recaptures, 0, 'neither asked nor clicked')
      }

      // ── 4. The saved act carries the mark ──
      ctx.step?.('item act marked by the chooser')
      const serialized = JSON.stringify({ url: PAGE, title: 'Tarea 7', html: '<html><body><div contenteditable="true" role="textbox" aria-multiline="true"></div></body></html>', frames: [] })
      const s3 = new CourseCaptureStore(join(tmp, 'acts'), { course: 'C', courseUrl: 'https://lms.chooser-test.invalid/course/x', assignments: [] })
      s3.scope = 'ai:t7'
      assert.equal(s3.putItemAct(PAGE, { label: 'Comenzar la tarea', tag: 'button' }, serialized, undefined, 'task-chooser')?.by, 'task-chooser')
      const plain = s3.putItemAct(`${PAGE}/other`, { label: 'Start a new thread', tag: 'button' }, serialized)
      assert.ok(plain && !('by' in plain), 'a word-rule act has no mark (existing captures read unchanged)')
      s3.save()
      const s4 = new CourseCaptureStore(join(tmp, 'acts'))
      s4.scope = 'rules:t7'
      assert.equal(s4.findItemAct(PAGE, undefined, { label: 'comenzar  LA tarea' })?.by, 'task-chooser', 'kept through a save, found from another scope')
      assert.equal(s4.itemActsAt(PAGE, undefined).length, 1)
      assert.equal(s4.itemActsAt(PAGE, 'some-state').length, 0, 'a chained click needs its state')

      // ── 5. The eval finds the element that is the saved pick ──
      ctx.step?.('eval: the saved pick among the offered elements')
      const labels: Record<string, ItemActControl> = { E1: { label: 'Inicio del curso', tag: 'a' }, E2: { label: ' Comenzar la  tarea', tag: 'button' }, E3: { label: 'Enviar', tag: 'button' } }
      const described: string[] = []
      const describe = async (id: string): Promise<ItemActControl | null> => {
        described.push(id)
        return labels[id] ?? null
      }
      assert.equal(await chooserPickFromCapture(s4, { pageUrl: PAGE }, ['E1', 'E3', 'E2'], describe), 'E2')
      described.length = 0
      assert.equal(await chooserPickFromCapture(s4, { pageUrl: `${PAGE}/other` }, ['E1', 'E2'], describe), null, 'a word-rule act is not a chooser pick')
      assert.equal(described.length, 0, 'no chooser pick saved for the state: nothing is read')
      assert.equal(await chooserPickFromCapture(s4, { pageUrl: `${PAGE}/unsaved` }, ['E2'], describe), null)
      assert.equal(await chooserPickFromCapture(s4, { pageUrl: PAGE }, ['E1', 'E3'], describe), null, 'the saved control not offered: no pick')

      // ── 6. The stand-in for the chooser, through the real chooser call ──
      ctx.step?.('eval: stand-in clicks the saved control, and only then')
      const ask = (goal: boolean) =>
        decideUniversalTaskStep({
          apiKey: KEY,
          model: 'gemini-3.5-flash',
          actionMap: MAP,
          taskTitle: 'C — Semana 7',
          completionMode: 'fill-and-review',
          stage: 'before-solve',
          unansweredCount: 0,
          ...(goal ? { goal: openWritingEditorGoal(TASK) } : {}),
          signal: AbortSignal.timeout(10_000)
        })
      const asked: LlmJsonRequest[] = []
      const tapWith = (pick: string | null) =>
        createEvalTap({
          caseId: 'unit',
          cassette: null,
          mode: 'replay',
          savedChooserClick: async (req) => {
            asked.push(req)
            return pick
          }
        })
      // A saved pick: the chooser's answer is a click on it, which the product then clicks
      let tap = tapWith('E2')
      setLlmInterceptor(tap.intercept)
      assert.deepEqual(await ask(true), { action: 'click', elementId: 'E2', reason: 'eval stand-in: the control the capture saw the task chooser pick' })
      assert.equal(asked.length, 1)
      assert.ok(isOpenWritingEditorStep(asked[0]), 'the request is the open-editor step')
      assert.deepEqual(taskStepElementIds(asked[0].promptText).sort(), ['E1', 'E2', 'E3', 'E4', 'E5'], 'every offered element')
      assert.equal(tap.calls()[0].answeredBy, 'stand-in')
      // The chooser asked without that goal: never the saved pick, the neutral answer byte for byte
      asked.length = 0
      tap = tapWith('E2')
      setLlmInterceptor(tap.intercept)
      assert.equal((await ask(false)).action, 'done')
      assert.equal(asked.length, 0, 'not asked for a chooser call without the goal')
      assert.equal(isOpenWritingEditorStep({ systemInstruction: tap.calls()[0].systemInstruction, promptText: tap.calls()[0].promptText }), false)
      assert.equal(tap.calls()[0].responseText, neutralResponseText({ promptText: '' }, 'navigation'))
      // No saved pick: today's neutral answer, byte for byte
      tap = tapWith(null)
      setLlmInterceptor(tap.intercept)
      assert.equal((await ask(true)).action, 'done')
      assert.equal(tap.calls()[0].responseText, neutralResponseText({ promptText: '' }, 'navigation'))
      // A tap with no saved material at all: the same
      const bare = createEvalTap({ caseId: 'unit', cassette: null, mode: 'replay' })
      setLlmInterceptor(bare.intercept)
      assert.equal((await ask(true)).action, 'done')
      assert.equal(bare.calls()[0].responseText, neutralResponseText({ promptText: '' }, 'navigation'))
    } finally {
      setLlmInterceptor(null)
      globalThis.fetch = realFetch
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}
