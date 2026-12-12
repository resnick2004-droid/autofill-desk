/**
 * Entry: the payment helpers for page scripts not yet in this package. Compiled to
 * `PAGE_PAYMENT_HELPERS`; `PAYMENT_PAGE_FNS` (policy/payment-signals.ts) binds them as
 * `afPayIsField` / `afPayInForm` inside those scripts.
 */
export { afPayInForm, afPayIsField } from '../shared/payment'
