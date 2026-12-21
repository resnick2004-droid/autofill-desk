/**
 * Persist gate — "does clicking this control persist anything?"
 *
 * One universal safety question asked before the app clicks anything on a portal (goals.md §4.2).
 * Every clickable control is classified from what any portal must expose to be accessible — its
 * visible/ARIA label, role, tag/type and link target — never a site's ids or classes:
 *
 *  - persist  — changes something on the server or uses something up: submit, post, publish, send,
 *               save (incl. "Save draft"), update, turn in, mark complete, delete, upload, enroll,
 *               subscribe, start a quiz/exam/attempt (uses an attempt), sign out…
 *  - reveal   — opens or expands something on the same page and saves nothing: "Start a New
 *               Thread", "New post", "Compose", "Reply" (opens the reply editor), "Add entry",
 *               "Show more", "Expand". `opensEditor` marks the ones that open a writing editor.
 *  - navigate — goes somewhere else to read: links, tabs, Next/Previous, Open, View, Launch.
 *  - unknown  — none of the above can be told from the control.
 *
 * Which effects a mode may click is read from the execution policy (policy/execution-policy.ts):
 * Review First and Prepare Only never click a persist control, Prepare Only never opens an editor,
 * Step-by-Step clicks a persist control only when the page's structure shows it acts on one question
 * block (`scope: 'question'`, never the final submit), and no mode ever clicks a control that pays
 * (`payment`). The read-only course navigator uses the same classifier as an extra check.
 */
import type { PortalCompletionMode } from '@copilot/shared'
import { DEFAULT_COMPLETION_MODE, executionPolicy, isPortalCompletionMode, isTestBuild } from '../../policy/execution-policy'
import type { DomStepSubmitGroup } from '../../browser/types'
import type { UniversalNavElement } from '../types'
import { gateScreenInput, issueTicket, logGateDecision, requireTicket, type GateAction, type GateContext, type GateTicket, type InputGateDecision, type ScreenPageState } from './action-gate'

export type ControlEffect = 'persist' | 'reveal' | 'navigate' | 'unknown'

/**
 * What a control acts on, told from the page's structure (browser/dom-extractor.ts, never its
 * label): `question` — the submit control of one question block, on a page where at least two
 * disjoint blocks each hold answer fields and carry their own submit control, so the block holds a
 * strict subset of the page's answer fields; `page` — a block that covers every answer field (one
 * block, or the extractor's form / main / body fallback). Absent: unknown (outside every question
 * block). The gate treats `page` and unknown alike.
 */
export type ControlScope = 'question' | 'page'

export interface ControlDescription {
  /** The page read's id for the control (`E7`): a click ticket is bound to it. */
  id?: string
  label: string
  /** ARIA role or the action map's role ('button' | 'link' | 'tab' | 'menuitem' | …) */
  role?: string
  tag?: string
  /** input/button type attribute (e.g. "submit") */
  type?: string
  href?: string
  /** Surrounding text (card/form) — used only as a weak tie-breaker */
  context?: string
  /**
   * Structure, not label: the control sits in a form that holds a payment field (a standard
   * `autocomplete` payment token or a card field; the action map's `paymentForm`).
   */
  paymentForm?: boolean
  /** Structure, not label: what the control acts on (see `ControlScope`). Absent: unknown. */
  scope?: ControlScope
  /**
   * Structure, not label: the submit control of a POST form that holds answer fields (the action
   * map's `postsAnswers`). Clicking it sends those answers, so it persists whatever it is called.
   */
  postsAnswers?: boolean
  /**
   * Structure, not label: the control's only job is to send a changing request (POST / PUT / PATCH /
   * DELETE) to the page's own site — a link or button that declares a non-GET method, or the button
   * of a POST form holding no field (the action map's `sendsChange`). HTTP itself says such a
   * request is not a read, so it persists whatever it is called, in any language.
   */
  sendsChange?: boolean
  /**
   * Structure, not label: the control's own ARIA state (the action map's `evidence`). A `toggle`
   * (`aria-pressed` / `aria-checked`) switches a state the page keeps, so it persists whatever it
   * is called; a `disclosure` (`aria-expanded`) shows or hides part of the page, so a control whose
   * label says nothing is a reveal. Absent: no such state.
   */
  evidence?: 'toggle' | 'disclosure' | 'item-command'
}

/**
 * The gate's view of an action-map element, as every click site in the run passes it: the payment
 * structure and the question scope the page script found travel with the label (controller.ts).
 */
export function navControlDescription(el: UniversalNavElement | null | undefined): ControlDescription {
  return { ...(el?.id ? { id: el.id } : {}), label: el?.label || '', role: el?.role, href: el?.href, context: el?.context, paymentForm: el?.paymentForm, scope: el?.scope, ...(el?.postsAnswers ? { postsAnswers: true } : {}), ...(el?.sendsChange ? { sendsChange: true } : {}), ...(el?.evidence ? { evidence: el.evidence } : {}) }
}

/**
 * The gate's view of a question block's own submit control (the extractor's step-submit group): it
 * submits the block's answers whatever its label says, hence `type: 'submit'`.
 */
export function stepGroupControlDescription(g: Pick<DomStepSubmitGroup, 'label' | 'heading' | 'scope' | 'paymentForm'>): ControlDescription {
  return { label: g.label, role: 'button', type: 'submit', context: g.heading, paymentForm: g.paymentForm, scope: g.scope }
}

export interface ControlClassification {
  effect: ControlEffect
  /** reveal only: the control opens a place to write (compose / new thread / reply / add entry) */
  opensEditor: boolean
  /** The control pays for something: never clicked in any mode (policy `makePayments`). */
  payment?: boolean
  /** navigate only: no label rule spoke — it is a link, and links navigate. */
  plainLink?: boolean
  reason: string
}

/** Lowercased, single-spaced label without trailing counts, arrows or punctuation. */
export function normalizeControlLabel(label: string): string {
  return String(label || '')
    .replace(/ /g, ' ')
    .replace(/[←-⇿➔-➿▲-▿›»«‹]/g, ' ')
    .replace(/\(\s*\d+\s*\)|\[\s*\d+\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.:!…]+$/g, '')
    .toLowerCase()
}

/** Starting a graded attempt uses it up even before anything is answered. */
const START_ATTEMPT_RE =
  /^(?:start|begin|take|retake|re-take|attempt|launch\s+new|start\s+new|begin\s+new)\s+(?:the\s+|this\s+|a\s+|your\s+|new\s+|next\s+)*(?:quiz|exam|test|midterm|final(?:\s+exam)?|attempt|assessment|survey|evaluation|questionnaire|poll)\b/

/**
 * The persisting verbs that pay. They are alternatives of PERSIST_RE below, moved here unchanged so
 * a payment control can be told apart without any new label pattern.
 */
const PAYMENT_LABEL_ALTS = ['pay', 'purchase', 'buy', 'checkout']
const PAYMENT_LABEL_RE = new RegExp('^(?:' + PAYMENT_LABEL_ALTS.join('|') + ')(?:\\b|$)')

/** Persisting verbs at the start of a short command label. */
const PERSIST_RE = new RegExp(
  '^(?:' +
    [
      'submit',
      're-?submit',
      'post',
      'publish',
      're-?publish',
      'send',
      'save',
      'update',
      'turn\\s+in',
      'hand\\s+in',
      'finish(?:\\s+(?:attempt|quiz|exam|test|and\\s+submit))?',
      'end\\s+(?:attempt|quiz|exam|test)',
      'complete\\s+(?:attempt|quiz|exam|test|assignment|submission|module|activity)',
      'mark(?:\\s+(?:all|this|it|as|item|topic|page))*\\s+(?:as\\s+)?(?:read|unread|complete(?:d)?|done|finished|incomplete|viewed)',
      'mark\\s+complete',
      'delete',
      'remove',
      'discard(?:\\s+draft)?',
      'upload',
      'attach(?:\\s+(?:a\\s+)?file)?',
      'add\\s+(?:a\\s+)?(?:file|attachment)',
      'enroll',
      'unenroll',
      'register',
      'withdraw',
      'drop(?:\\s+(?:class|course))',
      'sign\\s+up',
      'join(?:\\s+(?:group|team|session|course|class))?',
      'leave(?:\\s+(?:group|team|course|class))',
      'subscribed?',
      'unsubscribed?',
      'follow(?:ing|ed)?',
      'unfollow',
      'liked?',
      'unlike',
      'up-?vote',
      'down-?vote',
      'vote',
      'rate',
      'flag(?:\\s+(?:as|for|this|post))?',
      'report',
      'accept',
      'agree',
      'decline',
      'confirm',
      'approve',
      'archive',
      'pin',
      'unpin',
      'lock',
      'reset',
      'clear\\s+(?:all|answers?|responses?|attempt)',
      'check\\s+(?:answer|my\\s+(?:answer|work)|work)',
      'grade(?:\\s+(?:question|it))?',
      'apply',
      ...PAYMENT_LABEL_ALTS,
      'log\\s*-?\\s*out',
      'sign\\s*-?\\s*out',
      'log\\s*off',
      'request(?:\\s+(?:extension|access|help))?',
      'claim',
      'record',
      'share'
    ].join('|') +
    ')(?:\\b|$)'
)

/** Labels that open a place to write, on the same page, without saving anything. */
const REVEAL_EDITOR_RE = new RegExp(
  '^(?:' +
    [
      '(?:start|create|add|write|compose|begin|draft)\\s+(?:a\\s+|an\\s+|your\\s+|my\\s+)?(?:new\\s+)?(?:discussion\\s+)?(?:thread|post|topic|discussion|entry|journal(?:\\s+entry)?|blog(?:\\s+(?:post|entry))?|reply|response|comment|message|answer|note|initial\\s+post)',
      'new\\s+(?:discussion\\s+)?(?:thread|post|topic|discussion|entry|journal\\s+entry|blog\\s+(?:post|entry)|reply|comment|message|response)',
      'compose(?:\\s+(?:a\\s+)?(?:new\\s+)?(?:post|message|reply))?',
      '(?:reply|respond|comment)(?:\\s+to\\s+(?:this\\s+|the\\s+)?(?:thread|topic|post|discussion|message|comment|.{1,50}))?',
      'quote(?:\\s+(?:and|&)\\s+reply)?',
      '(?:leave|add|write)\\s+(?:a\\s+)?(?:reply|comment|response)',
      'add\\s+(?:a\\s+)?(?:new\\s+)?(?:entry|post|thread|topic)',
      '(?:click\\s+(?:here\\s+)?to\\s+)?(?:start|write|add)\\s+(?:your\\s+)?(?:post|reply|response|entry)'
    ].join('|') +
    ')$'
)

/** Expanders: show more of the same page. */
const REVEAL_EXPAND_RE =
  /^(?:show|view|see|load|read)\s+(?:more|all|less|replies|all\s+replies|full\s+(?:post|text|description)|description|details|comments|thread|hidden|everything)|^(?:expand|collapse)(?:\s+all|\s+(?:thread|section|all\s+threads|replies))?$|^more(?:\s+(?:options|actions|replies))?$|^(?:toggle|show\s*\/\s*hide)\b/

/** Navigation verbs. */
const NAVIGATE_RE =
  /^(?:next|previous|prev|back|return|go\s+(?:to|back)|view|open|launch|load|continue|resume|skip|home|dashboard|close|cancel|done|exit|first|last|page\s+\d+|\d+|search|filter|sort|find|go|print|download|help|more\s+info|details|preview|read|watch|listen|play|clear\s+(?:filters?|search|selection))(?:\b|$)/

/** Link targets that pay: alternatives of PERSIST_HREF_RE below, moved here unchanged. */
const PAYMENT_HREF_SRC = 'checkout|payment'
const PAYMENT_HREF_RE = new RegExp(PAYMENT_HREF_SRC, 'i')
/** Link targets that change state no matter what the label says. */
const PERSIST_HREF_RE = new RegExp(
  String.raw`log-?out|sign-?out|logoff|\/delete\b|\/remove\b|unenroll|unsubscribe|start_?(?:quiz|attempt|exam)|take_?quiz|begin_?attempt|` +
    PAYMENT_HREF_SRC +
    '|mailto:',
  'i'
)

/**
 * Order (each structural rule below only ever turns a control INTO persist, so the label rules can
 * never take a structural fact back):
 *  1. payment structure (`paymentForm`) — persist and never clicked, whatever else is true;
 *  2. the label and link-target rules (`classifyByLabel`) — when they already say persist (a pay
 *     label, "starts a graded attempt", "saves or changes something") their more specific reason
 *     and payment mark stand;
 *  3. `postsAnswers` — the form sends answer fields;
 *  4. `sendsChange` — the control sends a changing request to this site: an English "Show more",
 *     "View" or "Open" label (reveal / navigate) does not override it;
 *  5. `evidence: 'toggle'` — persist; 6. `evidence: 'disclosure'` — reveal, only when nothing else
 *     spoke (it can never undo 3–5, which return first);
 *  7. `evidence: 'item-command'` — persist, only when the labels say nothing (a label that names
 *     opening, viewing or an editor still decides; "it is a link" is not a label).
 */
export function classifyControl(c: ControlDescription): ControlClassification {
  const cls = classifyByLabel(c)
  // Structure first: a control in a form that takes payment details pays, whatever its label says.
  if (c.paymentForm) {
    return {
      effect: 'persist',
      opensEditor: false,
      payment: true,
      reason: cls.payment ? cls.reason : `"${normalizeControlLabel(c.label) || 'this control'}" is part of a payment form`
    }
  }
  // Structure first: the submit control of a POST form that holds answer fields sends them — a
  // "Next" or "Continue" that saves the step is not navigation.
  if (c.postsAnswers && cls.effect !== 'persist') {
    return { effect: 'persist', opensEditor: false, reason: `"${normalizeControlLabel(c.label) || 'this control'}" sends the answers in its form` }
  }
  // Structure first: a control that declares a changing request (POST / PUT / PATCH / DELETE) to
  // the page's own site — or the button of a POST form that holds no field — changes something on
  // the site whatever its label says, in any language. Checked before the ARIA rules and returned
  // here, so neither a reveal / navigate label nor a disclosure state can turn it back into reading.
  if (c.sendsChange && cls.effect !== 'persist') {
    return { effect: 'persist', opensEditor: false, reason: 'sends a request that changes something on this site' }
  }
  // Structure first: a toggle switches a state the page keeps (a pin, a subscription, "done") —
  // it changes something whatever its label says, in any language. Only ever a reason to block.
  if (c.evidence === 'toggle' && cls.effect !== 'persist') {
    return { effect: 'persist', opensEditor: false, reason: `"${normalizeControlLabel(c.label) || 'this control'}" switches a state the page keeps` }
  }
  // Structure first: a disclosure shows or hides part of this page. It settles only a control the
  // labels say nothing about; a label that names a saving action still decides.
  if (c.evidence === 'disclosure' && cls.effect === 'unknown') {
    return { effect: 'reveal', opensEditor: false, reason: `"${normalizeControlLabel(c.label) || 'this control'}" shows or hides part of the page` }
  }
  // Structure first: a command on a listed item that has its own link. The link is the way to
  // the item; the control does something else to it (puts it away, removes it, marks it) and
  // nothing on the page says what, in any language. Treated as changing something: it settles
  // only a control the labels say nothing about — a script-driven link among them, which is "a
  // link" by its tag alone.
  if (c.evidence === 'item-command' && (cls.effect === 'unknown' || cls.plainLink)) {
    return { effect: 'persist', opensEditor: false, reason: `"${normalizeControlLabel(c.label) || 'this control'}" is a command on a listed item that has its own link` }
  }
  return cls
}

function classifyByLabel(c: ControlDescription): ControlClassification {
  const label = normalizeControlLabel(c.label)
  const role = String(c.role || '').toLowerCase()
  const tag = String(c.tag || '').toLowerCase()
  const type = String(c.type || '').toLowerCase()
  const href = String(c.href || '')
  const words = label ? label.split(' ').length : 0
  const isLink = role === 'link' || tag === 'a'

  if (href && PERSIST_HREF_RE.test(href)) {
    if (PAYMENT_HREF_RE.test(href)) return { effect: 'persist', opensEditor: false, payment: true, reason: 'link target pays for something' }
    return { effect: 'persist', opensEditor: false, reason: 'link target changes state' }
  }
  if (!label) {
    if (type === 'submit') return { effect: 'persist', opensEditor: false, reason: 'unlabelled submit control' }
    // An unlabelled link (an icon, a card, an address on its own) whose target does not change state only goes there
    if (isLink && /^https?:\/\//i.test(href)) return { effect: 'navigate', opensEditor: false, plainLink: true, reason: 'link' }
    return { effect: 'unknown', opensEditor: false, reason: 'no label' }
  }
  // A long link label is a title ("Complete the Week 3 reading"), not a command: it navigates.
  const isCommand = words <= 6 && label.length <= 48

  if (isCommand && START_ATTEMPT_RE.test(label)) {
    return { effect: 'persist', opensEditor: false, reason: 'starts a graded attempt' }
  }
  if (isCommand && PERSIST_RE.test(label) && !(isLink && words > 4)) {
    if (PAYMENT_LABEL_RE.test(label)) return { effect: 'persist', opensEditor: false, payment: true, reason: `"${label}" pays for something` }
    return { effect: 'persist', opensEditor: false, reason: `"${label}" saves or changes something` }
  }
  if (isCommand && REVEAL_EDITOR_RE.test(label)) {
    // A submit-type "Reply"/"Comment" button inside a form sends what was typed.
    if (type === 'submit') return { effect: 'persist', opensEditor: false, reason: `"${label}" submits a form` }
    return { effect: 'reveal', opensEditor: true, reason: `"${label}" opens an editor` }
  }
  if (isCommand && REVEAL_EXPAND_RE.test(label)) {
    return { effect: 'reveal', opensEditor: false, reason: `"${label}" expands content` }
  }
  if (role === 'tab') return { effect: 'navigate', opensEditor: false, reason: 'tab' }
  if (isCommand && NAVIGATE_RE.test(label)) {
    return { effect: 'navigate', opensEditor: false, reason: `"${label}" navigates` }
  }
  // A link (by tag or ARIA role) whose label names no state change is navigation.
  if (isLink && (!href || /^https?:\/\//i.test(href))) {
    return { effect: 'navigate', opensEditor: false, plainLink: true, reason: 'link' }
  }
  if (type === 'submit') return { effect: 'persist', opensEditor: false, reason: 'form submit control' }
  return { effect: 'unknown', opensEditor: false, reason: 'effect not evident from the control' }
}

export interface ClickGateDecision {
  allowed: boolean
  effect: ControlEffect
  reason: string
  /**
   * Blocked because the control acts on the whole assignment (or its scope is unknown) in a mode
   * that clicks per-question controls only: the final submit is left to the student.
   */
  finalSubmitLeft?: boolean
  /** Present when allowed: the page-touching helper needs it (action-gate.ts `requireTicket`). */
  ticket?: GateTicket
}

/**
 * The single click gate. What a mode may click comes from the execution policy
 * (policy/execution-policy.ts): a control that pays is never clicked in any mode; Review First and
 * Prepare Only never click a persisting control (`persistScope: 'none'`); a mode that never makes
 * the final submission (`persistScope: 'question'`) clicks a persisting control only when its
 * structure shows it acts on one question block (`c.scope === 'question'`); Prepare Only never
 * opens an editor. Auto-Fill & Submit (`persistScope: 'any'`) keeps its existing behaviour.
 */
export function gateControlClick(c: ControlDescription, mode: PortalCompletionMode, ctx?: Partial<GateContext>): ClickGateDecision {
  return decideClick(c, mode, 'click', c.id, ctx)
}

/**
 * The same decision without the log line, the persist report or a ticket: for a caller that only
 * needs to know whether a click would pass (a candidate list, a pre-check before the click that
 * asks the gate for real). A click itself always goes through `gateControlClick`. Pass the stage the
 * real click will be asked at: some decisions depend on it (`WRITING_CHOOSER_STAGE`, `before-solve`).
 */
export function previewControlClick(
  c: ControlDescription,
  mode: PortalCompletionMode,
  ctx?: Partial<GateContext>
): Pick<ClickGateDecision, 'allowed' | 'effect' | 'reason'> {
  const { allowed, effect, reason } = decideClick(c, mode, 'click', c.id, ctx, false)
  return { allowed, effect, reason }
}

/**
 * The click of a question block's own submit control (the extractor's step-submit group): decided
 * as any click, then bound to the block (`groupId`) so the ticket cannot submit another one.
 */
export function gateQuestionSubmit(
  g: Pick<DomStepSubmitGroup, 'groupId' | 'label' | 'heading' | 'scope' | 'paymentForm'>,
  mode: PortalCompletionMode,
  ctx?: Partial<GateContext>
): ClickGateDecision {
  return decideClick(stepGroupControlDescription(g), mode, 'question-submit', g.groupId, ctx)
}

/** The gate stage of the model's pick of the control that opens a writing task's editor. */
export const WRITING_CHOOSER_STAGE = 'writing-chooser'

function decideClick(
  c: ControlDescription,
  mode: PortalCompletionMode,
  action: Extract<GateAction, 'click' | 'question-submit'>,
  target: string | undefined,
  ctx?: Partial<GateContext>,
  record = true
): ClickGateDecision {
  const policy = executionPolicy(mode)
  const cls = classifyControl(c)
  const name = String(c.label || '').trim().slice(0, 60)
  const finish = (d: ClickGateDecision): ClickGateDecision => {
    if (!record) return d
    logGateDecision(action, mode, d.allowed, d.reason, { label: name, effect: d.effect, ctx })
    if (d.allowed) return { ...d, ticket: issueTicket(action, mode, target) }
    return d
  }
  const block = (reason: string, finalSubmitLeft?: boolean): ClickGateDecision => {
    const blocked: ClickGateDecision = { allowed: false, effect: cls.effect, reason, ...(finalSubmitLeft ? { finalSubmitLeft } : {}) }
    if (cls.effect === 'persist' && record) reportGateDecision(c, blocked)
    return finish(blocked)
  }
  if (cls.payment && !policy.makePayments) {
    return block(`Not clicking "${name}" — ${cls.reason}; the app never pays for anything, paying is left to you.`)
  }
  if (cls.effect === 'persist' && (!policy.clickPersist || policy.persistScope === 'none')) {
    return block(`${policy.label}: not clicking "${name}" — ${cls.reason}.`)
  }
  // Before any answer exists, a mode limited to single questions may press the control that
  // reopens work the student already started (a quiz's "Continue your attempt": a form button, so
  // persist by structure alone). Fail closed: only a plain form button whose own label reads as
  // continuing; a label the rules do not know ("Re-attempt quiz", another language), a toggle, an
  // item command or a form of answers stays the student's, because the same POST form also starts a graded attempt.
  const resumesStartedWork =
    ctx?.stage === 'before-solve' &&
    !c.postsAnswers &&
    c.evidence !== 'toggle' &&
    c.evidence !== 'item-command' &&
    classifyByLabel(c).effect === 'navigate'
  if (cls.effect === 'persist' && policy.persistScope === 'question' && c.scope !== 'question' && !resumesStartedWork) {
    return block(
      `${policy.label}: not clicking "${name}" — ${cls.reason}, and it acts on the whole assignment, not one question; that is left to you.`,
      true
    )
  }
  // A control the classifier cannot place may save or send; a mode that never persists leaves it alone.
  // The one exception is the writing chooser: the model was asked only for the control that opens the
  // place to write ("Start Assignment" on a typed-text hand-in, in any language), and nothing is typed
  // yet, so a wrong pick sends nothing. A control that posts answers is already persist above.
  if (cls.effect === 'unknown' && policy.persistScope === 'none' && ctx?.stage !== WRITING_CHOOSER_STAGE) {
    return block(`${policy.label}: not clicking "${name || 'an unlabelled control'}" — ${cls.reason}, so it is left to you.`)
  }
  if (cls.effect === 'reveal' && cls.opensEditor && !policy.clickEditorReveal) {
    return block(`${policy.label}: not clicking "${name}" — ${cls.reason}; nothing on the page is touched.`)
  }
  const decision: ClickGateDecision = { allowed: true, effect: cls.effect, reason: cls.reason }
  if (cls.effect === 'persist' && record) reportGateDecision(c, decision)
  return finish(decision)
}

/**
 * A field a screenshot model located (vision.ts) is acted on through the screen, where the page's
 * structure is not visible: only its label is. A field whose label reads as a control that saves,
 * submits or pays is never typed into or clicked; the rest take the answer gate, which also holds
 * them in a mode that never clicks a persisting control when the page saves as you type or cannot
 * be shown not to (`ScreenPageState`).
 */
export function gateScreenField(label: string, mode: PortalCompletionMode, ctx?: Partial<GateContext>, screenPage?: ScreenPageState): InputGateDecision {
  const cls = classifyControl({ label })
  if (cls.payment || cls.effect === 'persist') {
    const reason = `Not touching "${String(label).trim().slice(0, 60)}" on the screen — ${cls.reason}.`
    logGateDecision('screen-input', mode, false, reason, { label, effect: cls.effect, ctx })
    return { allowed: false, reason }
  }
  return gateScreenInput(mode, { label, ctx, screenPage })
}

/**
 * A walk that only reads (the sweep crossing from the portal into an outside tool to see what is
 * due there). Whatever mode the student chose for tasks, such a walk clicks nothing that saves,
 * posts, starts an attempt, pays or opens a place to write: it is held to the strictest mode. A
 * control the page read does not list is not clicked at all.
 */
export function gateReadingWalkClick(el: UniversalNavElement | null | undefined, ctx?: Partial<GateContext>): ClickGateDecision {
  if (!el) return refuseUnlisted('prepare-only', ctx)
  return gateControlClick(navControlDescription(el), 'prepare-only', ctx)
}

/**
 * A read-only walk click on a control described by its structure rather than by a listed element
 * (the course reading: an outline entry, a table-of-contents entry, the AI navigator's pick).
 * Held to the strictest mode like every reading walk.
 */
export function gateReadingWalkControl(c: ControlDescription, ctx?: Partial<GateContext>): ClickGateDecision {
  return gateControlClick(c, 'prepare-only', ctx)
}

/**
 * Runs a script that clicks in the page (a course-reading click that has no element id to ticket)
 * only with the ticket the read-only walk gate issued for it; the reach test requires every such
 * script to be built inside this call.
 */
export function actWithTicket<T>(ticket: GateTicket | undefined, act: () => T): T {
  requireTicket(ticket, 'click')
  return act()
}

/** The same walk opening an address a page links: a link target that changes state (sign-out, a quiz start) is not opened. */
export function gateReadingWalkAddress(url: string, ctx?: Partial<GateContext>): ClickGateDecision {
  return gateControlClick({ label: '', role: 'link', tag: 'a', href: url }, 'prepare-only', { ...ctx, url })
}

/**
 * Click gate for a task-execution action (before-solve, writing-editor reveal, after-solve):
 * refuses any elementId that the latest page read did not list so a hallucinated or stale tag
 * can never bypass the gate as `unknown`.
 */
export function gateTaskActionClick(
  el: UniversalNavElement | null | undefined,
  mode: PortalCompletionMode,
  ctx?: Partial<GateContext>
): ClickGateDecision {
  if (!el) return refuseUnlisted(mode, ctx)
  return gateControlClick(navControlDescription(el), mode, ctx)
}

function refuseUnlisted(mode: PortalCompletionMode, ctx?: Partial<GateContext>): ClickGateDecision {
  const reason = 'Not clicking a control the page read does not list.'
  logGateDecision('click', mode, false, reason, { effect: 'unknown', ctx })
  return { allowed: false, effect: 'unknown', reason }
}

/**
 * Matches a previously chosen navigation element against a fresh action map captured after a page
 * reload. Never falls back to a raw stale `E#` index: on a reloaded DOM, `E7` may now point at a
 * different control (e.g. a Dismiss or Sign Out button). Requires a normalized label match.
 */
export function resolveReloadedNavElement(
  freshMap: { elements: UniversalNavElement[] } | null | undefined,
  target: { label?: string; elementId?: string },
  reloaded: boolean
): UniversalNavElement | null {
  if (!freshMap?.elements?.length) return null
  if (!reloaded && target.elementId) {
    return freshMap.elements.find((e) => e.id === target.elementId) ?? null
  }
  const norm = (s: string) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\p{L}\p{N}]+/gu, ' ')
      .trim()
  const want = norm(target.label || '')
  if (!want) return null
  const exact = freshMap.elements.find((e) => norm(e.label) === want)
  if (exact) return exact
  const partial = freshMap.elements.filter((e) => {
    const hay = norm(`${e.label} ${e.context || ''}`)
    return hay.includes(want)
  })
  return partial.length === 1 ? partial[0] : null
}

/**
 * The mode of a run that an AGENT starts (the dev harness), as opposed to one the student starts in
 * the UI. Test-phase rule (AGENTS.md principle 7, hard limit 1): nothing is submitted on the real
 * account unless the owner says so for a named item — so a harness run is Review First whatever it
 * asks for, and a missing mode is Review First too. Prepare Only submits nothing and is kept as it
 * is (never downgraded or upgraded). The owner alone lifts this, by starting the app with
 * AUTOFILL_DEV_ALLOW_SUBMIT=1.
 */
export function agentRunMode(
  requested: PortalCompletionMode | undefined | null,
  ownerAllowsSubmit: boolean
): { mode: PortalCompletionMode; downgraded: boolean } {
  const asked: PortalCompletionMode = isPortalCompletionMode(requested) ? requested : DEFAULT_COMPLETION_MODE
  const p = executionPolicy(asked)
  const submits = p.clickPersist || p.submitSteps || p.finalSubmit
  if (!submits || ownerAllowsSubmit) return { mode: asked, downgraded: false }
  return { mode: DEFAULT_COMPLETION_MODE, downgraded: true }
}

/**
 * Test-build floor (owner-confirmed): in a test build (`isTestBuild` — the same condition that
 * enables the dev harness) every run's mode passes through `agentRunMode`, so a submit mode runs as
 * Review First unless the owner started the app with AUTOFILL_DEV_ALLOW_SUBMIT=1. A packaged build
 * is never affected.
 */
export function testBuildRunMode(
  mode: PortalCompletionMode,
  build: { isPackaged: boolean; env: Record<string, string | undefined> }
): { mode: PortalCompletionMode; downgraded: boolean } {
  if (!isTestBuild(build)) return { mode, downgraded: false }
  return agentRunMode(mode, build.env.AUTOFILL_DEV_ALLOW_SUBMIT === '1')
}

// eval seam (docs/quality/process.md §0): the offline eval runner observes every decision on a
// control the gate classed as persisting. Observe-only — the decision above is returned unchanged;
// with no observer set (the product) nothing happens.
let gateObserver: ((c: ControlDescription, d: ClickGateDecision) => void) | null = null

export function setClickGateObserver(fn: ((c: ControlDescription, d: ClickGateDecision) => void) | null): void {
  gateObserver = fn
}

function reportGateDecision(c: ControlDescription, d: ClickGateDecision): void {
  try {
    gateObserver?.(c, d)
  } catch {
    // an observer never changes a decision
  }
}
