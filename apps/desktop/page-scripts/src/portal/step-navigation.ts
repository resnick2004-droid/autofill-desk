/**
 * Step navigation: clicks the first visible control whose label fits the phase —
 *  - `launch`: safe launch buttons ("Start Assignment", "Resume", "Begin");
 *  - `advance`: step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question");
 *  - anything else (`final-submit`): the final submit ("Submit Assignment", "Finish & Submit").
 * Which phase may run is decided outside (policy/execution-policy.ts, portal/persist-gate.ts).
 * Proctoring, sign-in / MFA and CAPTCHA pages stop it first. A control of a form that takes payment
 * details is never clicked, in any mode (policy makePayments).
 * Returns `{kind:'gate-flagged',reason}`, `{kind:'clicked',label}` or `{kind:'none'}` as JSON.
 */
import { afPayInForm } from '../shared/payment'

/** Arguments passed by `buildStepNavigationScript()` (portal/page-scripts.ts) as a JSON literal. */
export interface StepNavigationArgs {
  phase: string
}

const PROCTORING_RE = /respondus|lockdown browser|honorlock|proctorio|proctoru|examity/
const SIGN_IN_TEXT_RE = /sign in|log in|duo|two-factor|verify your identity/
const CAPTCHA_FRAME_SEL = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]'
const CANDIDATE_SEL = 'button, input[type="button"], input[type="submit"], a[role="button"], a.btn'

const LAUNCH_PATTERNS = [/^(start|begin|resume|launch|take|open)\b.*(assignment|quiz|homework|attempt|activity)?$/i, /^load .* in a new window$/i]
const ADVANCE_PATTERNS = [
  /^(submit answer|check answer|save & continue|save and continue|submit & continue|submit and continue|submit part|next question|next step|next page|continue|next\s*\u2192?)$/i,
  /submit.*continue|next\s+question|check\s+my\s+work/i
]
// Ported as the string script ran it: there `grade\s+(…|my\s+work|…)` sat in a template literal, which
// drops the backslash of `\s`, so the pattern the page received reads `grades+(…|mys+work|…)`.
// Kept exactly (A6 step 2 changes no behaviour); reported, not fixed here.
const FINAL_PATTERNS = [
  /^(submit assignment|submit quiz|submit exam|finish & submit|finish and submit|grades+(assignment|quiz|exam|test|submission|mys+work|all)|turn in|submit all|submit all and finish)$/i
]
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
  if (document.querySelector('input[type="password"]') && SIGN_IN_TEXT_RE.test(bodyText)) {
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
      if (patterns[p].test(txt)) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.click()
        return JSON.stringify({ kind: 'clicked', label: txt })
      }
    }
  }
  return JSON.stringify({ kind: 'none' })
}
