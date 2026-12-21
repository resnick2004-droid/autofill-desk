/**
 * Step navigation: clicks the first visible control whose label fits the phase —
 *  - `launch`: safe launch buttons ("Start Assignment", "Resume", "Begin");
 *  - `advance`: step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question");
 *  - anything else (`final-submit`): the final submit ("Submit Assignment", "Finish & Submit", and a
 *    discussion's own post button: "Post Reply" on Canvas, "Post to forum" on Moodle).
 * Which phase may run is decided outside (policy/execution-policy.ts, portal/safety/persist-gate.ts).
 * Proctoring, sign-in / MFA and CAPTCHA pages stop it first. A control of a form that takes payment
 * details is never clicked, in any mode (policy makePayments).
 * Returns `{kind:'gate-flagged',reason}`, `{kind:'clicked',label}` or `{kind:'none'}` as JSON.
 */
import { showsPasswordField } from '../shared/shown'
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
// A bare "Reply" / "Post" is a discussion's submit only when it sits within a few levels of an open
// text editor (Canvas labels the opener and the submit "Reply"); the opener sits above the editor, the submit after it.
const BARE_POST_RE = /^(reply|post|save)$/i
const EDITOR_SEL = 'textarea, [contenteditable="true"], iframe[id*="_ifr"], .mce-content-body'
function sitsBesideOpenEditor(el: any): boolean {
  let up: any = el.parentElement
  for (let i = 0; i < 3 && up; i++, up = up.parentElement) {
    const editors: any[] = Array.from(up.querySelectorAll(EDITOR_SEL))
    if (editors.some((ed) => isVisible(ed) && (ed.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)) return true
  }
  return false
}
const NEVER_RE = /reset|clear|cancel|delete|drop|withdraw/i

function clean(s: unknown): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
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

  for (let p = 0; p < patterns.length; p++) {
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i]
      if (!isVisible(el)) continue
      if (el.closest && el.closest('nav, header, [role="navigation"], [role="banner"]')) continue
      // Never a control of a form that takes payment details, in any mode (policy makePayments)
      if (afPayInForm(el)) continue
      const txt = clean(el.innerText || el.value || el.getAttribute('aria-label') || '')
      if (!txt || txt.length > 60) continue
      if (NEVER_RE.test(txt)) continue
      const bareDiscussionSubmit = phase !== 'launch' && phase !== 'advance' && BARE_POST_RE.test(txt) && sitsBesideOpenEditor(el)
      if (patterns[p].test(txt) || bareDiscussionSubmit) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.click()
        return JSON.stringify({ kind: 'clicked', label: txt })
      }
    }
  }
  return JSON.stringify({ kind: 'none' })
}
