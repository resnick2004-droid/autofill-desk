/**
 * Payment fields, told from structure (policy `makePayments`: never, in any mode).
 *
 * - The standard HTML autofill tokens for payment (WHATWG "autocomplete": every `cc-…` token —
 *   cc-name, cc-number, cc-exp, cc-exp-month, cc-exp-year, cc-csc, cc-type … — and
 *   `transaction-amount` / `transaction-currency`). A checkout form that wants browsers to fill a
 *   card uses them, in any language.
 * - The card terms the field extractor already treats as sensitive (field-extractor/constants.ts
 *   `SENSITIVE_RE`: cvv, cvc, card number, credit card), copied here unchanged — no new terms.
 *
 * Used by the field extractor, the action map (`paymentForm`) and step navigation (never clicked).
 */

/** One autocomplete token list (e.g. "billing cc-number") holds a payment token. */
const PAY_AUTOCOMPLETE_RE = /(?:^|\s)(?:cc-[a-z-]+|transaction-(?:amount|currency))(?:\s|$)/i

/** The card terms of the extractor's SENSITIVE_RE (unchanged). */
const PAY_CARD_RE = /cvv|cvc|card.?num|credit.?card/i

/**
 * An input/select whose autocomplete token is a payment one, or whose name / id / autocomplete /
 * aria-label carries one of the card terms.
 */
export function afPayIsField(el: Element | null | undefined): boolean {
  try {
    if (!el || el.nodeType !== 1) return false
    const tag = el.tagName
    if (tag !== 'INPUT' && tag !== 'SELECT') return false
    if (tag === 'INPUT') {
      const t = String((el as HTMLInputElement).type || 'text').toLowerCase()
      if (t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'file') return false
    }
    return afPayAttrs(el)
  } catch (e) {
    return false
  }
}

/**
 * The payment test on a control's own attributes, whatever the element: a payment autocomplete
 * token, or a card term in its name / id / autocomplete / aria-label. `afPayIsField` applies it to
 * inputs and selects; the field extractor also applies it to ARIA widgets (shared/aria.ts).
 */
export function afPayAttrs(el: Element): boolean {
  try {
    const ac = String(el.getAttribute('autocomplete') || '')
    if (PAY_AUTOCOMPLETE_RE.test(ac)) return true
    const sig = [el.getAttribute('name'), el.id, ac, el.getAttribute('aria-label')].join(' ')
    return PAY_CARD_RE.test(sig)
  } catch (e) {
    return false
  }
}

/** The control belongs to (or sits in) a form holding a payment field. */
export function afPayInForm(el: Element | null | undefined): boolean {
  try {
    const f = (el && (el as HTMLInputElement).form) || (el && el.closest ? el.closest('form') : null)
    if (!f || !f.querySelectorAll) return false
    const ctl = f.querySelectorAll('input, select')
    for (let i = 0; i < ctl.length; i++) {
      if (afPayIsField(ctl[i])) return true
    }
    if (f.elements) {
      for (let j = 0; j < f.elements.length; j++) {
        if (afPayIsField(f.elements[j])) return true
      }
    }
    return false
  } catch (e) {
    return false
  }
}
