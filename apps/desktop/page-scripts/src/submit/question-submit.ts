/**
 * A question block's own submit control (`data-af-qsubmit="<group>"`, stamped by the field
 * extractor's step groups): the click, and the probe read while the page answers it. Called by
 * `clickBrowserQuestionSubmit()` (electron/.../browser/step-submit.ts), which decides WHETHER to
 * click; this code only finds the stamped control and clicks it once.
 */
import { AF_QSUBMIT_ATTR } from '../shared/attributes'

export interface QuestionSubmitArgs {
  /** The question block's group id (the value of `data-af-qsubmit`) */
  gid: string
}

/**
 * Finds the stamped control (document, then open shadow roots and same-origin frames, depth first),
 * outlines it for 550 ms, focuses and clicks it. Returns `{ ok:false }` when it is missing or
 * disabled, else `{ ok, label, beforeInputs, beforeTextLen, beforeUrl, tagOnTopDoc }` read just
 * before the click.
 */
export function questionSubmitClick(args: QuestionSubmitArgs): string {
  const gid = args.gid
  function findBtn(root: any): any {
    if (!root || !root.querySelector) return null
    const hit = root.querySelector('[' + AF_QSUBMIT_ATTR + '="' + gid + '"]')
    if (hit) return hit
    const all = root.querySelectorAll('*')
    for (let i = 0; i < all.length; i++) {
      if (all[i].shadowRoot) {
        const sh = findBtn(all[i].shadowRoot)
        if (sh) return sh
      }
      if (all[i].tagName === 'IFRAME') {
        try {
          if (all[i].contentDocument) {
            const fh = findBtn(all[i].contentDocument)
            if (fh) return fh
          }
        } catch (e) {}
      }
    }
    return null
  }
  const btn = findBtn(document)
  if (!btn || btn.disabled) return JSON.stringify({ ok: false })
  const beforeInputs = document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length
  const beforeTextLen = document.body && document.body.innerText ? document.body.innerText.length : 0
  const tagOnTopDoc = Boolean(document.querySelector('[' + AF_QSUBMIT_ATTR + '="' + gid + '"]'))
  const label = String(btn.innerText || btn.value || btn.getAttribute('aria-label') || '')
    .replace(/\s+/g, ' ')
    .trim()
  try {
    btn.scrollIntoView({ behavior: 'smooth', block: 'center' })
  } catch (e) {}
  const prevOutline = btn.style.outline
  btn.style.outline = '3px solid #3ecf8e'
  setTimeout(function () {
    try {
      btn.style.outline = prevOutline
    } catch (e) {}
  }, 550)
  btn.focus && btn.focus()
  btn.click()
  return JSON.stringify({
    ok: true,
    label: label.slice(0, 80),
    beforeInputs: beforeInputs,
    beforeTextLen: beforeTextLen,
    beforeUrl: window.location.href,
    tagOnTopDoc: tagOnTopDoc
  })
}

/**
 * Read while waiting for the page to answer the click: ready state, address, title, number of
 * controls, text length, whether the stamped control is still in the top document and whether the
 * page shows itself busy. Reads only.
 */
export function questionSubmitProbe(args: QuestionSubmitArgs): string {
  const btn: any = document.querySelector('[' + AF_QSUBMIT_ATTR + '="' + args.gid + '"]')
  const btnTxt = btn ? String(btn.innerText || btn.value || '').toLowerCase() : ''
  const busyText = /submitting|saving|grading|loading|please wait/.test(btnTxt)
  const busyAttr = Boolean(btn && (btn.disabled || btn.getAttribute('aria-busy') === 'true'))
  const spinner = Boolean(document.querySelector('[aria-busy="true"], .loading:not([hidden]), .spinner:not([hidden]), [class*="submitting" i]'))
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    inputs: document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length,
    textLen: document.body && document.body.innerText ? document.body.innerText.length : 0,
    hasTag: Boolean(btn),
    isBusy: busyText || busyAttr || spinner
  })
}
