/**
 * Payment fields, told from structure (policy `makePayments`: never, in any mode), and controls
 * that send answers (HTTP semantics). The logic lives once, as TypeScript, in the page-script
 * package: apps/desktop/page-scripts/src/shared/payment.ts and shared/answer-post.ts. The field
 * extractor imports it there directly; the page scripts not yet in the package (action map, step
 * navigation) embed the strings below, which bind the compiled helpers under their old names.
 */
import { PAGE_ANSWER_POST, PAGE_PAYMENT_HELPERS } from '../browser/page-bundle.generated'

/**
 * In-page helpers for a script body (declarations, hoisted; the compiled module is evaluated once,
 * on first use):
 *  - `afPayIsField(el)` — an input/select whose autocomplete token is a payment one, or whose
 *    name / id / autocomplete / aria-label carries one of the card terms;
 *  - `afPayInForm(el)` — the control belongs to (or sits in) a form holding such a field.
 */
export const PAYMENT_PAGE_FNS = `
  var __afPayModule;
  function __afPay() { return __afPayModule || (__afPayModule = ${PAGE_PAYMENT_HELPERS}); }
  function afPayIsField(el) { return __afPay().afPayIsField(el); }
  function afPayInForm(el) { return __afPay().afPayInForm(el); }
`

/**
 * A control that sends answers, told from structure (HTTP semantics, any language): the submit
 * control of a form whose method is POST and which holds a field the student can fill. Clicking it
 * sends what is in those fields whatever its label says ("Next", "Continue", an arrow), so it saves.
 * A GET form (a search, a filter) and a control with no form are not judged here.
 *
 * In-page helper for a script body (a declaration, hoisted): `afPostSendsAnswers(el)`.
 */
export const ANSWER_POST_PAGE_FNS = `
  var __afPostModule;
  function afPostSendsAnswers(el) { return (__afPostModule || (__afPostModule = ${PAGE_ANSWER_POST})).afPostSendsAnswers(el); }
`
