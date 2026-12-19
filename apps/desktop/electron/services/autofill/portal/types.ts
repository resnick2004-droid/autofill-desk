import type { EmbeddedFrameScan } from '../browser/types'

export interface PortalScoutLink {
  text: string
  href: string
  context: string
  /**
   * The link sits in page chrome, by structure: a navigation or search landmark, the page's own
   * footer or header, a bar or menu of commands, an editor's own frame (page-scripts shared/chrome.ts).
   * Still a way to move around the portal; never material the instructions point at.
   */
  chrome?: boolean
}

export interface PortalScoutSnapshot {
  url: string
  title: string
  pageText: string
  links: PortalScoutLink[]
  formControlCount: number
  hasPasswordInput?: boolean
  /** Every embedded frame on the page (see portal/fallback/embedded-frames.ts) */
  embeddedFrames?: EmbeddedFrameScan
}

export interface PortalStepActionOutcome {
  kind: 'clicked' | 'gate-flagged' | 'none'
  label?: string
  reason?: string
}

export interface UniversalNavElement {
  id: string
  role: 'link' | 'button' | 'tab' | 'card' | 'iframe'
  label: string
  href: string
  context: string
  /** The control belongs to a form that takes payment details (page-scripts/src/shared/payment.ts): never clicked. */
  paymentForm?: boolean
  /**
   * The control is the submit control of a POST form that holds answer fields: clicking it sends
   * those answers whatever its label says (page-scripts/src/shared/answer-post.ts `afPostSendsAnswers`).
   */
  postsAnswers?: boolean
  /**
   * The control's only job is to send a changing request (POST / PUT / PATCH / DELETE) to the page's
   * own registrable site: a link or button that declares a non-GET method on itself (`data-method`,
   * `formmethod`), or the submit control of a POST form holding no field the student fills (only
   * hidden inputs and buttons). Clicking it changes something on the site whatever its label says
   * (page-scripts/src/shared/change-request.ts `afSendsChange`). A target on another site is a
   * hand-off to an outside tool and is not marked.
   */
  sendsChange?: boolean
  /**
   * The control is a question block's submit control and the extractor found its scope from the
   * page's structure (portal/safety/persist-gate.ts `ControlScope`). Absent: unknown.
   */
  scope?: 'question' | 'page'
  /**
   * What the control's own ARIA state says it is (page-scripts/src/portal/action-map.ts): a toggle
   * (`aria-pressed` / `aria-checked`: it switches a state the page keeps) or a disclosure
   * (`aria-expanded`: it shows or hides part of the page). Absent: no such state.
   */
  evidence?: 'toggle' | 'disclosure' | 'item-command'
}

export interface UniversalActionMap {
  url: string
  title: string
  pageSummary: string
  elements: UniversalNavElement[]
  safetyFlag: string | null
}

export interface DiscoveryTarget {
  elementId: string
  label: string
  href: string
  reason: string
}

export interface UniversalTaskDecision {
  action: 'click' | 'flag' | 'done'
  elementId?: string
  reason: string
}

