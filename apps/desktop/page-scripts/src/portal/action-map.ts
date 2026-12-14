/**
 * Universal indexed action map (no site-specific selectors): walks the document, open shadow roots
 * and same-origin frames and stamps every visible link, button, tab, menu item and clickable card
 * with `data-af-nav="E1".."E180"` (buttons and submit controls first, so action buttons are never
 * crowded out by help links), plus visible external frames. Each entry carries what structure says
 * about it: a form that takes payment details (`paymentForm`), the submit control of a POST form
 * holding answer fields (`postsAnswers`), a control whose only job is to send a changing request
 * (POST / PUT / PATCH / DELETE) to the page's own site (`sendsChange`), the question-block scope the field extractor found
 * (`scope`), and what its ARIA state says it is (`evidence`: a toggle that keeps a state, or a
 * disclosure that only shows or hides part of the page), or that it is a command on a listed
 * item that has its own link (`evidence: 'item-command'`). Returns the UniversalActionMap JSON (electron/.../portal/types.ts).
 */
import { showsPasswordField } from '../shared/shown'
import { AF_NAV_ATTR, AF_QSCOPE_ATTR, AF_QSUBMIT_ATTR } from '../shared/attributes'
import { afPostSendsAnswers } from '../shared/answer-post'
import { afSendsChange } from '../shared/change-request'
import { afPayInForm } from '../shared/payment'
import { clean } from '../shared/text'
import { collectOpenRoots } from './roots'

/** Most controls stamped. */
const MAX_ELEMENTS = 180
/** External frames are listed only while fewer than this many entries exist. */
const MAX_WITH_FRAMES = 125

const PROCTORING_RE = /respondus|lockdown browser|honorlock|proctorio|proctoru|examity/
const CAPTCHA_FRAME_SEL = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]'
/** Frames never listed (verification, analytics, video players). */
const SKIP_FRAME_RE = /recaptcha|hcaptcha|turnstile|google-analytics|doubleclick|youtube|vimeo/i

// Buttons & submit controls FIRST so action buttons (Submit Answer, Submit Assignment, Next) are
// never crowded out by dozens of help/resource links on busy homework platforms
const SELECTORS = ['button, input[type="submit"], input[type="button"], [role="button"], [role="tab"]', 'a[href], [role="link"], [role="menuitem"]']

const CARD_SEL = 'li, tr, article, [class*="card" i], [class*="todo" i], [class*="item" i], [class*="question" i], form, section'

interface NavElement {
  id: string
  role: string
  label: string
  href: string
  context: string
  paymentForm?: boolean
  postsAnswers?: boolean
  sendsChange?: boolean
  scope?: string
  evidence?: 'toggle' | 'disclosure' | 'item-command'
}

/**
 * What the control's own ARIA state says it is, in any language: a toggle (`aria-pressed`,
 * `aria-checked`: it switches a state the page keeps) or a disclosure (`aria-expanded`: it shows or
 * hides part of this page). A control that carries both is a toggle. Null: no such state.
 */
function ariaEvidence(el: any): 'toggle' | 'disclosure' | null {
  const state = (name: string): boolean => {
    const v = String(el.getAttribute(name) || '').toLowerCase()
    return v === 'true' || v === 'false' || v === 'mixed'
  }
  if (state('aria-pressed') || state('aria-checked')) return 'toggle'
  if (state('aria-expanded')) return 'disclosure'
  return null
}

/** What holds one entry of a list or a table. */
const ITEM_SEL = 'li, tr, article, [role="listitem"], [role="row"]'
/** Links of an item looked at. */
const MAX_ITEM_LINKS = 12

/** A link that names an address: not a script-driven one, a bare `#` or one with no `href`. */
function hasAddress(el: any): boolean {
  if (el.tagName !== 'A') return false
  const raw = String(el.getAttribute('href') || '').trim()
  return raw !== '' && raw.charAt(0) !== '#' && !/^javascript:/i.test(raw)
}

/**
 * A command on a listed item that has its own link, in any language: a button, or a link with no
 * address (script-driven), in an entry of a list or table, whose name holds the text of a link to
 * an address in that entry and more words ("Dismiss Week 1 Response", "Week 1 Response sil",
 * "Dismiss Week 1 Response from widget"). The link is the way to the item, so the control is
 * something else done to it — put away, removed, marked — and the page does not say what. Not a
 * control that opens a menu or part of the page (it says so).
 */
function isItemCommand(el: any, label: string): boolean {
  if (hasAddress(el) || el.getAttribute('aria-haspopup')) return false
  const item = el.closest ? el.closest(ITEM_SEL) : null
  if (!item) return false
  const names = [label, clean(el.getAttribute('aria-label') || ''), clean(el.getAttribute('title') || '')]
  const links = item.querySelectorAll('a[href]')
  for (let i = 0; i < links.length && i < MAX_ITEM_LINKS; i++) {
    const a = links[i]
    if (a === el || el.contains(a) || a.contains(el) || !hasAddress(a)) continue
    const text = clean(a.innerText || a.textContent || '').toLowerCase()
    if (text.length < 4) continue
    for (let k = 0; k < names.length; k++) {
      const name = names[k].toLowerCase()
      if (name.length > text.length && name.indexOf(text) >= 0) return true
    }
  }
  return false
}

function isVisible(el: any): boolean {
  if (!el || el.nodeType !== 1) return false
  if (el.hidden || el.disabled || el.getAttribute('aria-hidden') === 'true') return false
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const cs = win.getComputedStyle(el)
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false
  const r = el.getBoundingClientRect()
  return r.width >= 14 && r.height >= 12
}

export function actionMap(): string {
  const bodyText = clean(document.body ? document.body.innerText : '')
  const lowerBody = bodyText.toLowerCase()
  let safetyFlag: string | null = null
  if (PROCTORING_RE.test(lowerBody)) {
    safetyFlag = 'Proctored exam environment detected \u2014 flagged for manual completion.'
  } else if (showsPasswordField(document)) {
    safetyFlag = 'Login or multi-factor authentication screen detected \u2014 sign in manually first.'
  } else if (document.querySelector(CAPTCHA_FRAME_SEL)) {
    safetyFlag = 'CAPTCHA verification detected \u2014 paused for user.'
  }

  const roots: any[] = collectOpenRoots()

  const elements: NavElement[] = []
  let seq = 0
  const seenEl = new WeakSet<Element>()

  for (let sIdx = 0; sIdx < SELECTORS.length && seq < MAX_ELEMENTS; sIdx++) {
    for (let r = 0; r < roots.length && seq < MAX_ELEMENTS; r++) {
      const root = roots[r]
      if (!root.querySelectorAll) continue
      const list = root.querySelectorAll(SELECTORS[sIdx])
      for (let i = 0; i < list.length && seq < MAX_ELEMENTS; i++) {
        const el = list[i]
        if (seenEl.has(el) || !isVisible(el)) continue
        seenEl.add(el)

        const href = el.tagName === 'A' && el.href && /^https?:\/\//i.test(el.href) ? el.href : ''
        let label = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '')
        if (!label || label.length < 2) continue
        if (label.length > 120) label = label.slice(0, 120)

        const card = el.closest(CARD_SEL)
        const ctx = card ? clean(card.innerText || card.textContent || '').slice(0, 220) : label

        const roleAttr = (el.getAttribute('role') || '').toLowerCase()
        const role = roleAttr === 'tab' ? 'tab' : el.tagName === 'A' ? 'link' : 'button'
        const id = 'E' + ++seq
        el.setAttribute(AF_NAV_ATTR, id)
        const navEl: NavElement = { id: id, role: role, label: label, href: href, context: ctx }
        // Structure: the control belongs to a form that takes payment details (persist-gate paymentForm)
        if (afPayInForm(el)) navEl.paymentForm = true
        // Structure: the submit control of a POST form that holds answer fields sends those answers
        // whatever it is called (persist-gate postsAnswers)
        if (afPostSendsAnswers(el)) navEl.postsAnswers = true
        // Structure: a link or button that declares a non-GET request, or the button of a POST form
        // holding no field, aimed at the page's own site — it changes something there whatever it
        // is called, in any language (persist-gate sendsChange)
        if (afSendsChange(el)) navEl.sendsChange = true
        // Structure: the scope the field extractor found for a question block's submit control
        // (data-af-qscope; persist-gate ControlScope). Absent: unknown.
        const qScope = el.getAttribute(AF_QSUBMIT_ATTR) ? el.getAttribute(AF_QSCOPE_ATTR) : null
        if (qScope === 'question' || qScope === 'page') navEl.scope = qScope
        // Structure: the control's own ARIA state (persist-gate evidence)
        const evidence = ariaEvidence(el)
        if (evidence) navEl.evidence = evidence
        // Structure: a bare command on a listed item that has its own link
        else if (role !== 'tab' && isItemCommand(el, label)) navEl.evidence = 'item-command'
        elements.push(navEl)
      }
    }
  }

  // Also record visible external/LTI frames (verification and analytics excepted) — including frames
  // inside (nested) shadow roots and readable frames.
  try {
    const iframes: any[] = []
    for (let ri2 = 0; ri2 < roots.length; ri2++) {
      if (!roots[ri2].querySelectorAll) continue
      const frList = roots[ri2].querySelectorAll('iframe[src]')
      for (let fj = 0; fj < frList.length; fj++) iframes.push(frList[fj])
    }
    for (let fi = 0; fi < iframes.length && seq < MAX_WITH_FRAMES; fi++) {
      const fr = iframes[fi]
      if (!isVisible(fr)) continue
      const src = fr.src || ''
      if (!/^https?:\/\//i.test(src)) continue
      if (SKIP_FRAME_RE.test(src)) continue
      const frLabel = clean(fr.title || fr.getAttribute('aria-label') || 'Embedded external tool')
      const frId = 'E' + ++seq
      elements.push({ id: frId, role: 'iframe', label: frLabel.slice(0, 100), href: src, context: 'Embedded external tool iframe' })
    }
  } catch (e) {}

  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageSummary: bodyText.slice(0, 8000),
    elements: elements,
    safetyFlag: safetyFlag
  })
}
