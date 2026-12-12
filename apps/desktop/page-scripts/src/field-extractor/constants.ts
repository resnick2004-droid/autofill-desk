/** Fixed tables of the field extractor (ported unchanged from the former string script). */

import { AF_ID_ATTR } from '../shared/attributes'

/** The attribute every answer control the extractor offers is stamped with. */
export const ATTR = AF_ID_ATTR

/** Most figures (images, canvases) captured from one page. */
export const MAX_FIGURES = 40

/** Never walked (IFRAME is 0: walked through its same-origin document instead). */
export const IGNORE_TAGS: { [tag: string]: number } = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, META: 1, LINK: 1, HEAD: 1, IFRAME: 0 }

/** Elements that break the reading-order text into lines. */
export const BLOCK_TAGS: { [tag: string]: number } = {
  P: 1, DIV: 1, SECTION: 1, ARTICLE: 1, MAIN: 1, LI: 1, TR: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
  BLOCKQUOTE: 1, PRE: 1, BR: 1, HR: 1, FIELDSET: 1, LEGEND: 1, FORM: 1
}

export const SENSITIVE_RE = /password|passcode|otp|2fa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|captcha|recaptcha|turnstile|hcaptcha/i

export const PLACEHOLDER_SELECT_RE = /^(-+\s*)?(select|choose|pick|please select|none|\u2014|--).*$/i

/** ARIA roles of controls (their text is never read as a description). */
export const CONTROL_ROLES: { [role: string]: number } = {
  textbox: 1, searchbox: 1, combobox: 1, listbox: 1, radio: 1, checkbox: 1, button: 1, slider: 1, spinbutton: 1,
  switch: 1, menuitemcheckbox: 1, menuitemradio: 1
}

/** An element holding one of these is not consumed as a description (its content must still be walked). */
export const EMBED_SELECTOR =
  'input, textarea, select, button, img, canvas, svg, iframe, object, embed, video, audio, [contenteditable="true"], [contenteditable=""], [role="img"]'

// Per-question / final submit controls (e.g. "Submit Answer", "Check Answer" / "Submit Assignment")
export const STEP_SUBMIT_RE =
  /^(submit\s+(answer|part|question|response|work|solution|this\s+question|and\s+continue|&\s+continue)|check\s+(answer|my\s+work|work)|save\s+(and\s+continue|&\s+continue|answer)|grade\s+question|verify\s+answer)$/i
export const FINAL_SUBMIT_RE =
  /^(submit\s+(assignment|quiz|exam|test|all|homework|for\s+grading)|finish\s*(and|&)\s*submit|turn\s+in|submit\s+all\s+and\s+finish)$/i
export const EXCLUDE_BTN_RE = /reset|clear|cancel|delete|practice|show\s+answer|view\s+key|hint|help|ask\s+your/i

/** Landmark roles whose text is never the page's own instructions. */
export const SKIP_LANDMARK_ROLES: { [role: string]: number } = { navigation: 1, banner: 1, contentinfo: 1, complementary: 1, search: 1 }

/** ARIA widgets that are answer fields (shared/aria.ts), as a selector: they count like native controls. */
export const ARIA_FIELD_SEL = '[role="radio"], [role="checkbox"], [role="listbox"], [role="combobox"], [role="textbox"]'

/** Answer fields counted for a submit control's scope. */
export const SCOPE_FIELD_SEL =
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"], ' + ARIA_FIELD_SEL
