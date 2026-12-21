/**
 * The portal action gate: the one place that decides, and writes the action log for, every action
 * that can click, type or submit on a portal page.
 *
 * Why tickets: the browser helpers that touch a page (browser/step-submit.ts, the tab-following
 * click in browser/transport.ts, the screen driver in input-driver.ts) take a `GateTicket` and
 * refuse to act without an issued one. Only this module (and `gateControlClick` in persist-gate.ts,
 * which classifies controls and calls `issueTicket`) can make a ticket, so a path that never asked
 * the gate cannot reach the page: it fails at runtime, and `action-gate-reach.test.ts` fails at
 * test time on a new file that calls a page-touching helper without importing the gate.
 *
 * Per kind (what the mode's execution policy allows, policy/execution-policy.ts):
 *  - click:           what persist-gate.ts `gateControlClick` decides (payment, persisting, unknown, editor).
 *  - answer:          `typeAnswers` (and `typeIntoAutosavingPage` on a page that saves while typing).
 *  - question-submit: a click, with the block's own submit control described to the classifier.
 *  - final-submit:    `finalSubmit` only.
 *  - screen-input:    an answer typed or selected through the screen (screenshot fallback, vision); `typeAnswers`.
 */
import type { PortalCompletionMode } from '@copilot/shared'
import { executionPolicy } from '../../policy/execution-policy'
import { recordAction } from '../../action-log'

export type GateAction = 'click' | 'answer' | 'question-submit' | 'final-submit' | 'screen-input'

/** Who is asking and for which task: filled in by the controller, used only for the log. */
export interface GateContext {
  /** The code path: 'mission', 'quick-fill', 'screenshot', 'sweep', 'bench', 'harness'. */
  path: string
  stage?: string
  taskId?: string
  taskTitle?: string
  url?: string
}

export interface GateTicket {
  readonly action: GateAction
  /** The element id or question group the ticket was issued for; absent when it covers any. */
  readonly target?: string
  readonly mode: PortalCompletionMode
}

export class GateRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GateRefusedError'
  }
}

const issued = new WeakSet<object>()
let ambient: GateContext = { path: 'unspecified' }

/** The controller sets who is asking for the task it is running; null clears it. */
export function setGateContext(ctx: GateContext | null): void {
  ambient = ctx ?? { path: 'unspecified' }
}

export function currentGateContext(): GateContext {
  return ambient
}

/** Used by the gate functions only (this module and persist-gate.ts); the reach test pins that. */
export function issueTicket(action: GateAction, mode: PortalCompletionMode, target?: string): GateTicket {
  const t: GateTicket = Object.freeze({ action, mode, ...(target ? { target } : {}) })
  issued.add(t)
  return t
}

/**
 * A page-touching helper calls this first. Throws unless `ticket` is one this module issued, for the
 * same action and, when the helper names a target, the same element or group.
 */
export function requireTicket(ticket: GateTicket | null | undefined, action: GateAction, target?: string): void {
  if (!ticket || !issued.has(ticket)) throw new GateRefusedError(`The ${action} did not pass the portal action gate.`)
  if (ticket.action !== action) throw new GateRefusedError(`A ${ticket.action} ticket cannot make a ${action}.`)
  if (target && ticket.target && ticket.target !== target) {
    throw new GateRefusedError(`The ${action} ticket was issued for a different control.`)
  }
}

/** Writes the decision to the action log. Never throws. */
export function logGateDecision(
  action: GateAction,
  mode: PortalCompletionMode | string,
  allowed: boolean,
  reason: string,
  extra: { label?: string; effect?: string; ctx?: Partial<GateContext> } = {}
): void {
  const ctx = { ...ambient, ...(extra.ctx ?? {}) }
  try {
    recordAction({
      action,
      path: ctx.path,
      ...(ctx.stage ? { stage: ctx.stage } : {}),
      mode: String(mode),
      outcome: allowed ? 'allowed' : 'refused',
      reason,
      ...(extra.label ? { label: extra.label } : {}),
      ...(extra.effect ? { effect: extra.effect } : {}),
      ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
      ...(ctx.taskTitle ? { taskTitle: ctx.taskTitle } : {}),
      ...(ctx.url ? { url: ctx.url } : {})
    })
  } catch {
    // the log never changes a decision
  }
}

/**
 * What the screenshot path knows about the page it types into (it cannot see the page's structure):
 *  - clear:     the page shows no autosave signal and the app can watch what it sends while typing.
 *  - saves:     the page saves answers as they are typed (autosave guard, remembered route, or a request the save watch held).
 *  - unwatched: nothing could be read or watched (no readable tab, or a window outside the app's own
 *               browser or behind another window), so the page cannot be shown not to save. A static
 *               check that fails to run is no signal: the page is then `clear` only with the save watch on.
 * Absent counts as unwatched: a caller that never looked does not get to type.
 */
export type ScreenPageState = 'clear' | 'saves' | 'unwatched'

export interface InputGateDecision {
  allowed: boolean
  reason: string
  ticket?: GateTicket
  /** Set when the refusal is about the page, not the field: the answer is still worth preparing in a file. */
  pageHold?: boolean
}

function decideInput(
  action: 'answer' | 'final-submit' | 'screen-input',
  mode: PortalCompletionMode,
  opts: { label?: string; ctx?: Partial<GateContext>; autosavingPage?: boolean; screenPage?: ScreenPageState } = {}
): InputGateDecision {
  const p = executionPolicy(mode)
  let allowed: boolean
  let reason: string
  let pageHold = false
  if (action === 'final-submit') {
    allowed = p.finalSubmit && p.clickPersist
    reason = allowed ? `${p.label}: the final submit is allowed.` : `${p.label}: never makes the final submit; that is left to you.`
  } else if (opts.autosavingPage && !p.typeIntoAutosavingPage) {
    allowed = false
    reason = `${p.label}: this page saves answers as they are typed, so nothing is entered.`
  } else if (action === 'screen-input' && p.typeAnswers && !p.typeIntoAutosavingPage && !p.clickPersist && (opts.screenPage ?? 'unwatched') !== 'clear') {
    allowed = false
    pageHold = true
    reason =
      opts.screenPage === 'saves'
        ? `${p.label}: this page saves answers as they are typed, so nothing is typed; the answers are prepared in a file instead.`
        : `${p.label}: the app cannot tell whether this page saves answers as they are typed, so nothing is typed; the answers are prepared in a file instead.`
  } else {
    allowed = p.typeAnswers
    reason = allowed ? `${p.label}: answers may be entered.` : `${p.label}: nothing is entered on the page.`
    pageHold = !allowed && action === 'screen-input'
  }
  logGateDecision(action, mode, allowed, reason, { label: opts.label, ctx: opts.ctx })
  return allowed ? { allowed, reason, ticket: issueTicket(action, mode) } : { allowed, reason, ...(pageHold ? { pageHold } : {}) }
}

/** Before typing or selecting an answer in the page. */
export function gateAnswer(
  mode: PortalCompletionMode,
  opts?: { label?: string; ctx?: Partial<GateContext>; autosavingPage?: boolean }
): InputGateDecision {
  return decideInput('answer', mode, opts)
}

/** Before the whole-assignment submit. */
export function gateFinalSubmit(mode: PortalCompletionMode, opts?: { label?: string; ctx?: Partial<GateContext> }): InputGateDecision {
  return decideInput('final-submit', mode, opts)
}

/** Before an answer is typed or selected through the screen (screenshot fallback, vision-located fields). */
export function gateScreenInput(mode: PortalCompletionMode, opts?: { label?: string; ctx?: Partial<GateContext>; screenPage?: ScreenPageState }): InputGateDecision {
  return decideInput('screen-input', mode, opts)
}
