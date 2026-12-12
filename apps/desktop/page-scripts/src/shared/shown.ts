/**
 * What the student can actually see, and the sign-in wall that follows from it. Structure only.
 */

/**
 * A control the student can actually see: rendered, with everything that contains it rendered too.
 * An element's own style is not enough: `display` is not inherited, so a field inside a
 * folded-away dialog still computes as shown. A portal page can carry a password field in such a
 * dialog on every signed-in page; counted as shown, it made a real assignment page read as a
 * sign-in wall (measured on a real page, 2026-12-12).
 */
export function isRendered(el: any): boolean {
  try {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    return el.getClientRects().length > 0
  } catch (e) {
    return true
  }
}

/**
 * A sign-in wall in this document: a password field the student can see (AGENTS.md "Session/auth
 * state": on a page other than the portal's home, a password field means a sign-in wall only when
 * it is shown together with everything that contains it). No words are read.
 */
export function showsPasswordField(doc: Document): boolean {
  const fields = doc.querySelectorAll('input[type="password"]')
  for (let i = 0; i < fields.length; i++) if (isRendered(fields[i])) return true
  return false
}
