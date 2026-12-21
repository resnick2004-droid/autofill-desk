/**
 * Item acts opened by the task chooser (bench/course-capture.ts `ItemAct.by`; docs/quality/process.md
 * §0). Dev only, read-only: the capture's mirror of the product's second way to open a writing
 * task's editor (controller.ts, the pre-solve loop): when no word rule knows a compose or reply
 * control (`revealWritingEditor` answers `no-reveal-control`), the product asks the task chooser
 * (`decideUniversalTaskStep`) with the goal `open-writing-editor`, clicks what it picks only through
 * the click gate, and counts the click only if a place to write appeared (`openedWritingBox`).
 *
 * The capture asks the same chooser with the same goal (`openWritingEditorGoal`) and judges the click
 * the same way (`waitForOpenedWritingBox`). The pick is checked against the gate as a Review First run
 * checks it, at the same stage (`WRITING_CHOOSER_STAGE`), and the click operation passes the gate
 * itself at that stage: the capture presses exactly what the run would press, a control no rule places
 * included, so the state after each such click is saved for the eval to replay. A control the gate
 * classes as persisting is never clicked, whatever the mode would allow. The control must also be one
 * the page can describe (its visible label), since the replay finds the saved state by that label.
 *
 * Pure apart from the operations it is given; no portal named, no label words.
 */
import type { DomFieldDescriptor, DomPageSnapshot } from '../browser/types'
import { classifyControl, navControlDescription, previewControlClick, WRITING_CHOOSER_STAGE } from '../portal/safety/persist-gate'
import type { UniversalActionMap, UniversalTaskDecision } from '../portal/types'
import { openWritingEditorGoal, waitForOpenedWritingBox, type OpenWritingTask } from '../portal/writing/open-writing'
import type { ItemActControl } from './course-capture'

export interface ChooserOpenOps {
  /**
   * The capture request asked for the model (`ai: true`) and a key is saved. Otherwise the chooser is
   * never asked and nothing is clicked: the capture behaves as before the chooser was mirrored.
   */
  ai: boolean
  /** The writing task the page is (`detectOpenWritingTask`, with the item's hand-in). */
  task: OpenWritingTask
  /** The fields shown before the click (the outcome is judged against them). */
  before: DomFieldDescriptor[]
  captureActionMap: () => Promise<UniversalActionMap | null>
  /** The task chooser, asked as the product asks it before solving (Review First). */
  decide: (p: { actionMap: UniversalActionMap; goal: ReturnType<typeof openWritingEditorGoal>; unansweredCount: number }) => Promise<UniversalTaskDecision>
  /** The control's visible label, role and tag, read from the page (null: not found or no label). */
  describe: (elementId: string) => Promise<ItemActControl | null>
  /**
   * Clicks the element (and follows a new tab), recording it as `control`. The click passes the click
   * gate in Review First at `stage`; a refused click is `ok: false`.
   */
  click: (elementId: string, control: ItemActControl, stage: string) => Promise<{ ok: boolean }>
  recapture: () => Promise<DomPageSnapshot | null>
  wait: (ms: number) => Promise<void>
  signal?: AbortSignal
}

export type ChooserOpenOutcome =
  /** The chooser's click opened a place to write. */
  | 'opened'
  /** `ai` is off: the chooser was not asked, nothing clicked. */
  | 'not-asked'
  /** The chooser picked nothing (or the page's controls could not be read). */
  | 'no-pick'
  /** The pick is a control the Review First gate refuses, or one the page cannot describe: nothing clicked. */
  | 'gate-stop'
  | 'click-failed'
  /** Clicked, and no new place to write appeared. */
  | 'not-opened'

export interface ChooserOpenResult {
  outcome: ChooserOpenOutcome
  control?: ItemActControl
  reason: string
}

export async function openEditorByChooserForCapture(ops: ChooserOpenOps): Promise<ChooserOpenResult> {
  if (!ops.ai) return { outcome: 'not-asked', reason: 'the task chooser is asked only with ai: true and a saved API key' }
  const map = await ops.captureActionMap()
  if (!map) return { outcome: 'no-pick', reason: 'page controls unreadable' }
  const decision = await ops.decide({ actionMap: map, goal: openWritingEditorGoal(ops.task), unansweredCount: ops.before.length })
  if (decision.action !== 'click' || !decision.elementId) {
    return { outcome: 'no-pick', reason: `the task chooser picked no control (${decision.action}: ${String(decision.reason || '').slice(0, 120)})` }
  }
  const el = map.elements.find((e) => e.id === decision.elementId)
  const desc = navControlDescription(el)
  if (!el || classifyControl(desc).effect === 'persist') {
    return { outcome: 'gate-stop', reason: 'the task chooser picked a control that saves or changes something — nothing clicked' }
  }
  const gate = previewControlClick(desc, 'fill-and-review', { stage: WRITING_CHOOSER_STAGE })
  if (!gate.allowed) return { outcome: 'gate-stop', reason: gate.reason }
  const control = await ops.describe(decision.elementId)
  if (!control || !control.label) return { outcome: 'gate-stop', reason: 'the picked control has no readable label — nothing clicked' }
  if (ops.signal?.aborted) return { outcome: 'click-failed', control, reason: 'stopped' }
  const clk = await ops.click(decision.elementId, control, WRITING_CHOOSER_STAGE)
  if (!clk.ok) return { outcome: 'click-failed', control, reason: `"${control.label.slice(0, 60)}" could not be clicked` }
  const opened = await waitForOpenedWritingBox(ops.before, { recapture: ops.recapture, wait: ops.wait, signal: ops.signal })
  return opened
    ? { outcome: 'opened', control, reason: `"${control.label.slice(0, 60)}" (picked by the task chooser) opened a place to write` }
    : { outcome: 'not-opened', control, reason: `"${control.label.slice(0, 60)}" (picked by the task chooser) did not open a place to write` }
}
