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
 * The student's-browser wait after a navigation (electron/.../browser/transport-applescript.ts
 * `navigateBrowserTabAndWait`): as `pageState`, and a page whose only text is a loading message.
 */
export function navigationState(): string {
  const bodyTxt = (document.body && document.body.innerText ? document.body.innerText : '').trim()
  const hasAutoForm = !!document.querySelector(AUTO_FORM_SELECTOR)
  const hasBusy = !!document.querySelector(BUSY_SELECTOR)
  const looksLoading =
    bodyTxt.length < 320 &&
    /^(?:\s*(?:loading|redirecting|launching|please wait|signing in|authenticating|one moment|connecting)[\.…!\s]*)+$/i.test(bodyTxt)
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: bodyTxt.length,
    hasAutoForm: hasAutoForm,
    isLoading: (hasBusy && bodyTxt.length < 320) || looksLoading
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
