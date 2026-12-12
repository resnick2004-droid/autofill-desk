/**
 * Eval only: read-only diagnosis of a saved after-click state in the eval item tab
 * (electron/.../eval/act-probe.ts `describeActState`). Counts, sizes and rule names only: no page
 * text, labels, ids or addresses. The walk verdict mirrors the field extractor's own skip rules
 * (hidden, ignored tags, the early stops of its walk), applied to the parent chain from each editable
 * frame up to the document body (light DOM parents, then the shadow host).
 */

const SENSITIVE_RE = /password|passcode|otp|2fa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|captcha|recaptcha|turnstile|hcaptcha/i
const IGNORE: Record<string, number> = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, META: 1, LINK: 1, HEAD: 1 }

/** The capture's mark on what the live layout hid (scripts/page-corpus/capture-page.js). */
const HIDDEN_MARK = 'data-af-h'

function size(r: any): string {
  return r ? Math.round(r.width) + 'x' + Math.round(r.height) : '?'
}

function clean(s: unknown): string {
  return String(s || '').replace(/ /g, ' ').replace(/[ \t\r\n]+/g, ' ').trim()
}

function hiddenRule(el: any): string {
  if (el.hidden) return 'hidden attribute'
  if (el.getAttribute('aria-hidden') === 'true') return 'aria-hidden'
  const win = el.ownerDocument && el.ownerDocument.defaultView
  const cs = win && win.getComputedStyle(el)
  if (!cs) return ''
  if (cs.display === 'none') return 'display none'
  if (cs.visibility === 'hidden') return 'visibility hidden'
  if (cs.opacity === '0') return 'opacity 0'
  return ''
}

function earlyStop(el: any): string {
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return 'inside a form control'
  if (el.isContentEditable) return 'inside an editable ancestor'
  if ((el.getAttribute('role') || '').toLowerCase() === 'textbox') return 'inside a role=textbox ancestor'
  if (tag === 'IMG' || tag === 'CANVAS') return 'inside an image'
  if ((el.classList && el.classList.contains('katex')) || tag === 'MATH') return 'inside math'
  if (el.classList && (el.classList.contains('MathJax') || tag === 'MJX-CONTAINER')) return 'inside math'
  if (el.classList && el.classList.contains('mq-editable-field')) return 'inside a math input'
  return ''
}

function undefinedCustom(el: any): boolean {
  const n = el.localName || ''
  try {
    return n.indexOf('-') > 0 && !el.ownerDocument.defaultView.customElements.get(n)
  } catch (e) {
    return false
  }
}

interface StopRule {
  depth: number
  rule: string
  custom: boolean
  undef: boolean
  marked: boolean
  isFrame: boolean
}

export function actStateProbe(): string {
  const frames: any[] = []
  let readable = 0
  let editableBodies = 0
  let editableElements = 0
  let roots = 0
  function collect(root: any): void {
    const all = root.querySelectorAll('*')
    for (let i = 0; i < all.length; i++) {
      const el = all[i]
      if (el.shadowRoot) {
        roots++
        collect(el.shadowRoot)
      }
      const tag = el.tagName
      if (tag === 'IFRAME' || tag === 'FRAME') frames.push(el)
      else if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) editableElements++
    }
  }
  collect(document)
  const details: unknown[] = []
  for (let f = 0; f < frames.length; f++) {
    const fr = frames[f]
    let d: any = null
    try {
      d = fr.contentDocument
    } catch (e) {
      d = null
    }
    if (!d || !d.body) continue
    readable++
    const body = d.body
    const editable = body.isContentEditable || String(d.designMode).toLowerCase() === 'on'
    if (!editable) continue
    editableBodies++
    if (details.length >= 3) continue
    // DOM parent chain from the frame up to the document body (light parents, then shadow hosts)
    const chain: any[] = []
    let cur = fr
    let hosts = 0
    while (cur && cur.nodeType === 1) {
      chain.push(cur)
      if (cur === document.body || cur === document.documentElement) break
      let next = cur.parentElement
      if (!next && cur.getRootNode) {
        const rn = cur.getRootNode()
        next = rn && rn.host ? rn.host : null
        if (next) hosts++
      }
      cur = next
    }
    const top = chain.length && chain[chain.length - 1] === document.documentElement ? chain.length - 1 : chain.length
    let undef = 0
    let marked = 0
    let stop: StopRule | null = null
    // The extractor walks top-down from document.body: the first rule hit from the top decides
    for (let k = top - 1; k >= 0; k--) {
      const el = chain[k]
      if (undefinedCustom(el)) undef++
      if (el.hasAttribute(HIDDEN_MARK)) marked++
      if (stop) continue
      let rule = IGNORE[el.tagName] ? 'ignored tag' : hiddenRule(el)
      if (!rule && k > 0) rule = earlyStop(el)
      if (rule)
        stop = {
          depth: k,
          rule: rule,
          custom: (el.localName || '').indexOf('-') > 0,
          undef: undefinedCustom(el),
          marked: el.hasAttribute(HIDDEN_MARK),
          isFrame: k === 0
        }
    }
    let bodyRule = ''
    if (!stop) {
      bodyRule = hiddenRule(body)
      if (!bodyRule && (body.disabled || body.readOnly)) bodyRule = 'disabled or read-only'
      if (!bodyRule) {
        const sig = [body.getAttribute('name'), body.id, body.getAttribute('autocomplete'), body.getAttribute('aria-label')].join(' ')
        if (SENSITIVE_RE.test(sig)) bodyRule = 'sensitive name'
      }
    }
    const inner = String(body.innerText || '')
    const whole = String(body.textContent || '')
    const value = clean(inner || whole)
    if (!stop && !bodyRule && value) bodyRule = 'body already has text (counted as answered, not a field)'
    const fcs = fr.ownerDocument.defaultView.getComputedStyle(fr)
    details.push({
      frame: size(fr.getBoundingClientRect()),
      frameDisplay: fcs.display,
      frameVisibility: fcs.visibility,
      body: size(body.getBoundingClientRect()),
      innerChars: clean(inner).length,
      textChars: clean(whole).length,
      ancestors: top,
      hosts: hosts,
      undefinedCustom: undef,
      marked: marked,
      stop: stop,
      bodyRule: bodyRule
    })
  }
  return JSON.stringify({
    frames: frames.length,
    readable: readable,
    editableBodies: editableBodies,
    editableElements: editableElements,
    roots: roots,
    details: details
  })
}
