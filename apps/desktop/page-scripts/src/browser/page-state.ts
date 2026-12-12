/**
 * Structural page state read by the transports while they wait for a page to settle, and the small
 * scroll passes they make. Reads only, except the scrolls (which put the page back where it was,
 * or move it by one screen).
 */

/** A sign-in / tool-launch hand-off form that posts itself (SAML, OpenID, OAuth 1, LTI). */
const AUTO_FORM_SELECTOR =
  'input[name="SAMLResponse"], input[name="id_token"], input[name="oauth_signature"], input[name="lti_message_type"]'
const BUSY_SELECTOR = '[aria-busy="true"], [role="progressbar"]'

/**
 * The app browser's wait (electron/.../browser/transport-owned.ts `waitForOwnedReady`): ready
 * state, address, title, text length, a hand-off form, a busy marker on a page with little text.
 */
export function pageState(): string {
  const b = (document.body && document.body.innerText ? document.body.innerText : '').trim()
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: b.length,
    hasAutoForm: !!document.querySelector(AUTO_FORM_SELECTOR),
    busy: !!document.querySelector(BUSY_SELECTOR) && b.length < 320
  })
}

/**
 * A hand-off form that posts itself, whatever its fields are called: a POST form whose controls are
 * all hidden (at least one hidden field, nothing a person could fill or press) on a page with
 * little text. Sign-in and tool-launch hand-offs of any product look like this.
 */
function hasHandOffForm(): boolean {
  const forms: any = document.querySelectorAll('form')
  for (let i = 0; i < forms.length && i < 20; i++) {
    const f = forms[i]
    if (String(f.getAttribute('method') || '').toLowerCase() !== 'post') continue
    const controls: any = f.querySelectorAll('input, select, textarea, button')
    let hidden = 0
    let shown = 0
    for (let k = 0; k < controls.length; k++) {
      const c = controls[k]
      if (c.tagName === 'INPUT' && String(c.type).toLowerCase() === 'hidden') hidden++
      else if (c.getClientRects().length > 0 && getComputedStyle(c).visibility !== 'hidden') shown++
    }
    if (hidden > 0 && shown === 0) return true
  }
  return false
}

/** A timed redirect (`<meta http-equiv="refresh">`): the page is a stop on the way. */
function hasTimedRedirect(): boolean {
  const metas = document.querySelectorAll('meta[http-equiv]')
  for (let i = 0; i < metas.length; i++) {
    if (String(metas[i].getAttribute('http-equiv') || '').toLowerCase() === 'refresh') return true
  }
  return false
}

/** A status region (`role=status` / `role=alert` / `aria-live`) that holds the page's whole text. */
function statusOnly(bodyTxt: string): boolean {
  if (!bodyTxt) return false
  const regions: any = document.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')
  for (let i = 0; i < regions.length; i++) {
    const t = String(regions[i].innerText || '').trim()
    if (t && t.length >= bodyTxt.length * 0.8) return true
  }
  return false
}

/** An endless animation running on a shown element: a spinner (CSS animation or transition). */
function endlessAnimationShown(): boolean {
  const all: any[] = typeof (document as any).getAnimations === 'function' ? (document as any).getAnimations() : []
  for (let i = 0; i < all.length && i < 200; i++) {
    const a = all[i]
    try {
      if (a.playState !== 'running') continue
      const timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null
      if (!timing || timing.iterations !== Infinity) continue
      const el = a.effect.target
      if (!el || !el.getClientRects || el.getClientRects().length === 0) continue
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.display === 'none') continue
      return true
    } catch (e) {
      /* an animation this engine cannot describe: not counted */
    }
  }
  return false
}

/**
 * The student's-browser wait after a navigation (electron/.../browser/transport-applescript.ts
 * `navigateBrowserTabAndWait`): as `pageState` (a hand-off form also by its shape: a short page's
 * POST form with only hidden fields), and a page with little text that says by its
 * structure that it is still on its way: a busy or progress marker, a timed redirect, a status
 * region holding all its text, or a spinner (an endless animation). No words are read, so a
 * "Cargando…" page counts as a "Loading…" one does.
 */
export function navigationState(): string {
  const bodyTxt = (document.body && document.body.innerText ? document.body.innerText : '').trim()
  const short = bodyTxt.length < 320
  const hasAutoForm = !!document.querySelector(AUTO_FORM_SELECTOR) || (short && hasHandOffForm())
  const waiting =
    short && (!!document.querySelector(BUSY_SELECTOR) || hasTimedRedirect() || statusOnly(bodyTxt) || endlessAnimationShown())
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: bodyTxt.length,
    hasAutoForm: hasAutoForm,
    isLoading: waiting
  })
}

/**
 * Before the portal scout (both transports' `captureExternalPortalScout`): scroll to the bottom and
 * straight back, so lists that load as they come into view start loading. Returns '1'.
 */
export function scrollHydrate(): string {
  const y = window.scrollY || 0
  const h = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)
  window.scrollTo(0, h)
  window.scrollTo(0, y)
  return '1'
}

/**
 * One screen down for the screenshot reader (controller.ts `readScreen` → `pageDown`): 'true' when
 * the page moved more than 4 px, 'false' at the bottom.
 */
export function scrollPageDown(): string {
  const y = window.scrollY
  window.scrollBy(0, Math.round(window.innerHeight * 0.9))
  return String(window.scrollY > y + 4)
}
