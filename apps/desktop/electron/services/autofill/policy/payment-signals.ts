/**
 * Payment fields, told from structure (policy `makePayments`: never, in any mode).
 *
 * - The standard HTML autofill tokens for payment (WHATWG "autocomplete": every `cc-…` token —
 *   cc-name, cc-number, cc-exp, cc-exp-month, cc-exp-year, cc-csc, cc-type … — and
 *   `transaction-amount` / `transaction-currency`). A checkout form that wants browsers to fill a
 *   card uses them, in any language.
 * - The card terms the field extractor already treats as sensitive (browser/dom-extractor.ts
 *   `SENSITIVE_RE`: cvv, cvc, card number, credit card), copied here unchanged — no new terms.
 *
 * Strings only, embedded in the page scripts (field extractor, action map, step navigation).
 */

/** One autocomplete token list (e.g. "billing cc-number") holds a payment token. */
export const PAYMENT_AUTOCOMPLETE_RE_SOURCE = String.raw`(?:^|\s)(?:cc-[a-z-]+|transaction-(?:amount|currency))(?:\s|$)`

/** The card terms of the extractor's SENSITIVE_RE (unchanged). */
export const CARD_FIELD_RE_SOURCE = String.raw`cvv|cvc|card.?num|credit.?card`

/**
 * In-page helpers (plain ES5 function declarations, prefixed `afPay`):
 *  - `afPayIsField(el)` — an input/select whose autocomplete token is a payment one, or whose
 *    name / id / autocomplete / aria-label carries one of the card terms;
 *  - `afPayInForm(el)` — the control belongs to (or sits in) a form holding such a field.
 */
export const PAYMENT_PAGE_FNS = `
  var AF_PAY_AC_RE = new RegExp(${JSON.stringify(PAYMENT_AUTOCOMPLETE_RE_SOURCE)}, 'i');
  var AF_PAY_CARD_RE = new RegExp(${JSON.stringify(CARD_FIELD_RE_SOURCE)}, 'i');
  function afPayIsField(el) {
    try {
      if (!el || el.nodeType !== 1) return false;
      var tag = el.tagName;
      if (tag !== 'INPUT' && tag !== 'SELECT') return false;
      if (tag === 'INPUT') {
        var t = String(el.type || 'text').toLowerCase();
        if (t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'file') return false;
      }
      var ac = String(el.getAttribute('autocomplete') || '');
      if (AF_PAY_AC_RE.test(ac)) return true;
      var sig = [el.getAttribute('name'), el.id, ac, el.getAttribute('aria-label')].join(' ');
      return AF_PAY_CARD_RE.test(sig);
    } catch (e) { return false; }
  }
  function afPayInForm(el) {
    try {
      var f = (el && el.form) || (el && el.closest ? el.closest('form') : null);
      if (!f || !f.querySelectorAll) return false;
      var ctl = f.querySelectorAll('input, select');
      for (var i = 0; i < ctl.length; i++) { if (afPayIsField(ctl[i])) return true; }
      if (f.elements) { for (var j = 0; j < f.elements.length; j++) { if (afPayIsField(f.elements[j])) return true; } }
      return false;
    } catch (e) { return false; }
  }
`

/**
 * A control that sends answers, told from structure (HTTP semantics, any language): the submit
 * control of a form whose method is POST and which holds a field the student can fill. Clicking it
 * sends what is in those fields whatever its label says ("Next", "Continue", an arrow), so it saves.
 * A GET form (a search, a filter) and a control with no form are not judged here.
 *
 * In-page helper (plain ES5, prefixed `afPost`): `afPostSendsAnswers(el)`.
 */
export const ANSWER_POST_PAGE_FNS = `
  function afPostSendsAnswers(el) {
    try {
      if (!el || el.nodeType !== 1) return false;
      var tag = el.tagName;
      var type = String(el.getAttribute('type') || '').toLowerCase();
      var submits = (tag === 'BUTTON' && (type === '' || type === 'submit')) || (tag === 'INPUT' && (type === 'submit' || type === 'image'));
      if (!submits) return false;
      var f = el.form || null;
      if (!f) return false;
      var method = String(el.getAttribute('formmethod') || f.getAttribute('method') || 'get').toLowerCase();
      if (method !== 'post') return false;
      var ctl = f.elements || [];
      for (var i = 0; i < ctl.length; i++) {
        var c = ctl[i];
        if (c === el || c.disabled) continue;
        if (c.tagName === 'TEXTAREA' || c.tagName === 'SELECT') return true;
        if (c.tagName === 'INPUT') {
          var t = String(c.type || 'text').toLowerCase();
          if (t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'search') continue;
          return true;
        }
      }
      return Boolean(f.querySelector && f.querySelector('[contenteditable="true"], [contenteditable=""]'));
    } catch (e) { return false; }
  }
`
