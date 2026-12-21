/**
 * Step navigation: clicks the first visible control whose label fits the phase —
 *  - `launch`: safe launch buttons ("Start Assignment", "Resume", "Begin");
 *  - `advance`: step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question");
 *  - anything else (`final-submit`): the final submit ("Submit Assignment", "Finish & Submit", and a
 *    discussion's own post button: "Post to forum" on Moodle, an open editor's own bare "Reply" on Canvas).
 * Which phase may run is decided outside (policy/execution-policy.ts, portal/safety/persist-gate.ts).
 * Proctoring, sign-in / MFA and CAPTCHA pages stop it first. A control of a form that takes payment
 * details is never clicked, in any mode (policy makePayments).
 * Returns `{kind:'gate-flagged',reason}`, `{kind:'clicked',label}` or `{kind:'none'}` as JSON.
 */
import { isRendered, showsPasswordField } from '../shared/shown'
import { afPayInForm } from '../shared/payment'

/** Arguments passed by `buildStepNavigationScript()` (portal/mission/page-scripts.ts) as a JSON literal. */
export interface StepNavigationArgs {
  phase: string
}

const PROCTORING_RE = /respondus|lockdown browser|honorlock|proctorio|proctoru|examity/
const CAPTCHA_FRAME_SEL = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]'
const CANDIDATE_SEL = 'button, input[type="button"], input[type="submit"], a[role="button"], a.btn'

const LAUNCH_PATTERNS = [/^(start|begin|resume|launch|take|open)\b.*(assignment|quiz|homework|attempt|activity)?$/i, /^load .* in a new window$/i]
const ADVANCE_PATTERNS = [
  /^(submit answer|check answer|save & continue|save and continue|submit & continue|submit and continue|submit part|next question|next step|next page|continue|next\s*\u2192?)$/i,
  /submit.*continue|next\s+question|check\s+my\s+work/i
]
// "grade <thing>": as a string script this pattern lost its backslashes (it reached the page as
// `grades+(…|mys+work|…)`) and never matched; written as intended since the move to the package.
const FINAL_PATTERNS = [
  /^(submit assignment|submit quiz|submit exam|finish & submit|finish and submit|grade\s+(assignment|quiz|exam|test|submission|my\s+work|all)|turn in|submit all|submit all and finish|post reply|post response|post to forum|submit post)$/i
]
// A bare "Reply" / "Post" / "Save" is a discussion's submit only when it is an open editor's own: the
// first such control after the editor, with nothing to read between the two. Canvas labels the
// opener above the editor "Reply" too, and sets its submit six levels out from the editor, past the
// editor's status line ("p span") and an Attach and a Cancel button (practice Canvas, 2026-12-21),
// so how far apart the two sit in the page's tree says nothing. A heading, or more than
// BESIDE_TEXT_MAX characters outside controls, between them means the control belongs to something
// else: a classmate's post with its own Reply, another section's Save.
const BARE_POST_RE = /^(reply|post|save)$/i
const EDITOR_SEL = 'textarea, [contenteditable="true"], iframe[id*="_ifr"], .mce-content-body'
const CONTROL_SEL = 'button, a, input, select, textarea, label, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"]'
const HEADING_SEL = 'h1, h2, h3, h4, h5, h6, [role="heading"]'
const BESIDE_TEXT_MAX = 40

/** Shown to a sighted student: rendered and larger than a screen reader's 1-pixel text. */
function readsOnScreen(el: any): boolean {
  if (!isRendered(el)) return false
  const r = el.getBoundingClientRect()
  return r.width >= 2 && r.height >= 2
}

function nothingToReadBetween(editor: any, control: any): boolean {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  walker.currentNode = editor
  let chars = 0
  for (let n: any = walker.nextNode(); n && n !== control; n = walker.nextNode()) {
    if (editor.contains(n)) continue
    if (n.nodeType === 1) {
      if (n.matches(HEADING_SEL) && readsOnScreen(n)) return false
      continue
    }
    const host = n.parentElement
    if (!host || host.closest(CONTROL_SEL) || !readsOnScreen(host)) continue
    chars += clean(n.nodeValue).length
    if (chars > BESIDE_TEXT_MAX) return false
  }
  return true
}

/** The bare post controls that are an open editor's own (see BARE_POST_RE above). */
function openEditorsOwnPosts(candidates: any[]): Set<any> {
  const own = new Set<any>()
  const bare = candidates.filter((el) => BARE_POST_RE.test(labelOf(el)) && readsOnScreen(el))
  if (bare.length === 0) return own
  const editors: any[] = Array.from(document.querySelectorAll(EDITOR_SEL)).filter(isVisible)
  for (const ed of editors) {
    const next = bare.find((el) => (ed.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    if (next && nothingToReadBetween(ed, next)) own.add(next)
  }
  return own
}
const NEVER_RE = /reset|clear|cancel|delete|drop|withdraw/i

function clean(s: unknown): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

function labelOf(el: any): string {
  return clean(el.innerText || el.value || el.getAttribute('aria-label') || '')
}

function isVisible(el: any): boolean {
  if (!el || el.nodeType !== 1) return false
  if (el.hidden || el.disabled) return false
  const cs = window.getComputedStyle(el)
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false
  const r = el.getBoundingClientRect()
  return r.width >= 16 && r.height >= 14
}

export function stepNavigation(args: StepNavigationArgs): string {
  const phase = args.phase
  const bodyText = clean(document.body ? document.body.innerText : '').toLowerCase()
  // Hard safety stops: never bypass proctoring, MFA, logins, or CAPTCHAs
  if (PROCTORING_RE.test(bodyText)) {
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Proctored exam detected \u2014 skipped for manual handling.' })
  }
  if (showsPasswordField(document)) {
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Login or MFA screen detected \u2014 sign in first.' })
  }
  if (document.querySelector(CAPTCHA_FRAME_SEL)) {
    return JSON.stringify({ kind: 'gate-flagged', reason: 'CAPTCHA verification detected \u2014 paused for user.' })
  }

  const candidates: any[] = Array.from(document.querySelectorAll(CANDIDATE_SEL))
  const patterns = phase === 'launch' ? LAUNCH_PATTERNS : phase === 'advance' ? ADVANCE_PATTERNS : FINAL_PATTERNS
  const editorPosts = phase !== 'launch' && phase !== 'advance' ? openEditorsOwnPosts(candidates) : new Set<any>()

  for (let p = 0; p < patterns.length; p++) {
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i]
      if (!isVisible(el)) continue
      if (el.closest && el.closest('nav, header, [role="navigation"], [role="banner"]')) continue
      // Never a control of a form that takes payment details, in any mode (policy makePayments)
      if (afPayInForm(el)) continue
      const txt = labelOf(el)
      if (!txt || txt.length > 60) continue
      if (NEVER_RE.test(txt)) continue
      if (patterns[p].test(txt) || editorPosts.has(el)) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.click()
        return JSON.stringify({ kind: 'clicked', label: txt })
      }
    }
  }
  return JSON.stringify({ kind: 'none' })
}
