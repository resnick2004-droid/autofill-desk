/**
 * An error message the page shows after a hand-in (Submit for me): "Something went wrong…" above an
 * editor whose post never left, a form the portal sent back. Read only, by structure and colour; no
 * words and no product's class names, so it holds on any portal and in any language.
 *
 * A message is a text the page announces: it sits in a live region (role alert or status, or
 * aria-live), or a live region elsewhere holds the same text (Canvas shows its banner in a plain box
 * and announces the words in an off-screen region). Accessible portals must announce such messages
 * (WCAG 2.1, 4.1.3 Status Messages), and an assertive region alone says nothing about which kind it
 * is: Moodle announces a success the same way. So a message counts only when the student can see it
 * and the banner's own box says error: a class or a variant attribute naming an error, or red
 * (the danger colour of every design system: Bootstrap's alert-danger, Instructure's error alert,
 * Brightspace's critical alert). Warnings (amber), successes (green) and notes (blue) are not errors.
 *
 * Returns `{ messages: string[] }` as JSON, each message's words once, at most 3.
 */

const LIVE_SEL = '[role="alert"], [role="status"], [aria-live]:not([aria-live="off"])'
/** Word parts of a class name or a variant attribute that name an error ("alert-danger", "has-error", type="critical"). */
const ERROR_PARTS = /^(error|errors|danger|critical|fail|failed|failure|invalid)$/
const VARIANT_ATTRS = ['type', 'variant', 'kind', 'severity', 'status', 'intent', 'tone', 'level', 'data-variant', 'data-type', 'data-kind', 'data-severity', 'data-status']
/** How far a banner's box may reach above the element holding its words, and how much more text it may hold (an icon's name, a close button). */
const BOX_LEVELS = 3
const BOX_EXTRA_CHARS = 40
const MESSAGE_MAX = 200

function clean(s: unknown): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

/** The words a region announces: what is slotted into it counts (a web component's region holds only a slot). */
function announcedText(el: Element): string {
  if (el.tagName === 'SLOT') {
    const nodes: Node[] = (el as HTMLSlotElement).assignedNodes({ flatten: true })
    return clean(nodes.map((n) => n.textContent || '').join(' '))
  }
  return clean(el.querySelector('slot') ? (el as HTMLElement).innerText : el.textContent)
}

/** Every element of the document and its open shadow roots, in order, bounded. */
function allElements(root: Document | ShadowRoot, out: Element[], depth: number): void {
  const els = root.querySelectorAll('*')
  for (let i = 0; i < els.length && out.length < 6000; i++) {
    out.push(els[i])
    const sr = (els[i] as any).shadowRoot as ShadowRoot | null
    if (sr && depth < 6) allElements(sr, out, depth + 1)
  }
}

/** Seen by the student: rendered, at least a small box, and on the page rather than parked off-screen for screen readers. */
function isSeen(el: Element): boolean {
  try {
    if (typeof (el as any).checkVisibility === 'function' && !(el as any).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const r = el.getBoundingClientRect()
    if (r.width < 8 || r.height < 8) return false
    const doc = el.ownerDocument
    const pageWidth = Math.max(doc.documentElement ? doc.documentElement.scrollWidth : 0, window.innerWidth)
    return r.right > 0 && r.left < pageWidth && r.bottom + window.scrollY > 0
  } catch (e) {
    return false
  }
}

function namesError(el: Element): boolean {
  const cls = typeof (el as any).className === 'string' ? ((el as any).className as string) : el.getAttribute('class') || ''
  const tokens = cls.split(/\s+/)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!t) continue
    // "ic-flash-error", "alert_danger", "errorBox", "textDanger": split at dashes, underscores and capitals
    const parts = t.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().split(/[-_]+/)
    for (let k = 0; k < parts.length; k++) if (ERROR_PARTS.test(parts[k]) || /^error/.test(parts[k])) return true
  }
  for (let i = 0; i < VARIANT_ATTRS.length; i++) {
    const v = (el.getAttribute(VARIANT_ATTRS[i]) || '').toLowerCase().trim()
    if (v && ERROR_PARTS.test(v)) return true
  }
  return false
}

/** A colour as red as a danger colour: hue within 20° of red, clearly saturated, neither near black nor near white, mostly opaque. */
function isRed(css: string): boolean {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(css || '')
  if (!m) return false
  const alpha = m[4] === undefined ? 1 : /%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4])
  if (!(alpha >= 0.5)) return false
  const r = parseFloat(m[1]) / 255
  const g = parseFloat(m[2]) / 255
  const b = parseFloat(m[3]) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (max !== r || d === 0) return false
  const light = (max + min) / 2
  const sat = d / (1 - Math.abs(2 * light - 1))
  let hue = 60 * ((g - b) / d)
  if (hue < 0) hue += 360
  return sat >= 0.4 && light >= 0.15 && light <= 0.95 && (hue <= 20 || hue >= 340)
}

function paintedRed(el: Element): boolean {
  let cs: CSSStyleDeclaration
  try {
    cs = window.getComputedStyle(el)
  } catch (e) {
    return false
  }
  if (isRed(cs.backgroundColor) || isRed(cs.color)) return true
  const sides: Array<[string, string]> = [
    ['borderTopWidth', 'borderTopColor'],
    ['borderLeftWidth', 'borderLeftColor'],
    ['borderBottomWidth', 'borderBottomColor']
  ]
  for (let i = 0; i < sides.length; i++) if (parseFloat((cs as any)[sides[i][0]]) >= 1 && isRed((cs as any)[sides[i][1]])) return true
  return el instanceof SVGElement && isRed(cs.fill)
}

/** The parent, crossing out of a shadow root to its host. */
function up(el: Element): Element | null {
  if (el.parentElement) return el.parentElement
  const root = el.getRootNode ? el.getRootNode() : null
  return root && (root as ShadowRoot).host ? (root as ShadowRoot).host : null
}

/**
 * The banner's own box says error: the element holding the words, or a box around it that holds
 * little else (an icon, a close button), or a part shown inside one of those (the icon's block).
 */
function looksLikeError(el: Element, words: string): boolean {
  let box: Element | null = el
  for (let level = 0; box && level <= BOX_LEVELS; level++, box = up(box)) {
    if (level > 0 && clean((box as HTMLElement).innerText).length > words.length + BOX_EXTRA_CHARS) break
    if (namesError(box) || paintedRed(box)) return true
    const inner = box.querySelectorAll('*')
    for (let i = 0; i < inner.length && i < 40; i++) if (isSeen(inner[i]) && (namesError(inner[i]) || paintedRed(inner[i]))) return true
  }
  return false
}

export function pageErrors(): string {
  const els: Element[] = []
  allElements(document, els, 0)
  // The words the page announces: each live region's text and each of its parts' text
  const announced: string[] = []
  for (let i = 0; i < els.length; i++) {
    if (!els[i].matches(LIVE_SEL)) continue
    const parts = [els[i]].concat(Array.prototype.slice.call(els[i].children))
    for (let j = 0; j < parts.length; j++) {
      const t = announcedText(parts[j])
      if (t && t.length <= MESSAGE_MAX * 2 && announced.indexOf(t) === -1) announced.push(t)
    }
  }
  const messages: string[] = []
  if (announced.length === 0) return JSON.stringify({ messages })
  for (let i = 0; i < els.length && messages.length < 3; i++) {
    const el = els[i]
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HTML|BODY|HEAD)$/.test(el.tagName)) continue
    const words = clean((el as HTMLElement).innerText !== undefined ? (el as HTMLElement).innerText : el.textContent)
    if (!words || announced.indexOf(words) === -1 || messages.indexOf(words.slice(0, MESSAGE_MAX)) !== -1) continue
    // The innermost element holding the words: a child that holds them too goes first
    let child: Element | null = null
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (clean((c as HTMLElement).innerText) === words) child = c
    if (child) continue
    if (!isSeen(el) || !looksLikeError(el, words)) continue
    messages.push(words.slice(0, MESSAGE_MAX))
  }
  return JSON.stringify({ messages })
}
