/** Text helpers shared by in-page scripts. */

/** Collapses whitespace runs (non-breaking spaces included) to one space and trims. */
export function clean(s: unknown): string {
  return String(s || '').replace(/\u00a0/g, ' ').replace(/[ \t\r\n]+/g, ' ').trim()
}
