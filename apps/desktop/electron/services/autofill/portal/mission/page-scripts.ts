import type { PortalScoutLink, PortalScoutSnapshot } from '../types'
import { pageScriptCall } from '../../browser/page-script-call'
import { isPortalCourseHome } from '../course/connectors/portal-addresses'
import {
  PAGE_ACTION_MAP,
  PAGE_CLICK_NAV_ELEMENT,
  PAGE_PORTAL_SCOUT,
  PAGE_PORTAL_SCROLL_SWEEP,
  PAGE_STEP_NAVIGATION
} from '../../browser/page-bundle.generated'

/**
 * The portal's page scripts. Their in-page code is TypeScript in the page-script package
 * (apps/desktop/page-scripts/src: `portal/` modules, one entry each in `entries/`), compiled to the
 * `PAGE_…` constants of browser/page-bundle.generated.ts (`npm run build:page-scripts`). Each builder
 * here returns ONE expression yielding a string result (a promise of one for the scroll sweep), with
 * its arguments as a JSON literal.
 */

/**
 * Async in-page scroll sweep for Study Browser: smoothly scrolls main window AND
 * any large scrollable inner pane top-to-bottom so lazy-loaded to-do lists, messages and
 * assignments render completely before extraction. Resolves to 'ok'.
 */
export function buildPortalScrollSweepScript(): string {
  return pageScriptCall(PAGE_PORTAL_SCROLL_SWEEP)
}

/**
 * Universal, portal-agnostic extractor: reads ALL visible text top-to-bottom (main doc +
 * Shadow DOM + same-origin iframes), hoists To-Do/Upcoming/Sidebar widgets, and captures
 * every clickable link with full surrounding row/card context (PortalScoutSnapshot JSON).
 */
export function buildPortalScoutScript(): string {
  return pageScriptCall(PAGE_PORTAL_SCOUT)
}

/** Identify distinct course homepage URLs on a portal dashboard for optional Deep Course Scan */
export function extractCourseLinks(scout: PortalScoutSnapshot, maxCourses = 6): PortalScoutLink[] {
  const seen = new Set<string>()
  const out: PortalScoutLink[] = []
  for (const link of scout.links) {
    if (out.length >= maxCourses) break
    const isCourseUrl =
      /\/courses?\/[^/?#]+(?:\/?$|\?)/i.test(link.href) ||
      /course_id=|courseid=/i.test(link.href) ||
      isPortalCourseHome(link.href)
    if (!isCourseUrl) continue
    const cleanHref = link.href.split('#')[0]
    if (seen.has(cleanHref)) continue
    seen.add(cleanHref)
    out.push(link)
  }
  return out
}

/**
 * Universal step-navigation script:
 * - Clicks safe launch buttons ("Start Assignment", "Resume", "Begin") when phase === 'launch'.
 * - Clicks step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question", "Continue")
 *   when phase === 'advance' and mode allows step submission.
 * - Clicks final submit ("Submit Assignment", "Finish & Submit") ONLY when phase === 'final-submit'
 *   and the user explicitly chose 'fill-and-submit'.
 * Never a control of a form that takes payment details (shared/payment.ts in the package).
 */
export function buildStepNavigationScript(
  phase: 'launch' | 'advance' | 'final-submit'
): string {
  return pageScriptCall(PAGE_STEP_NAVIGATION, { phase })
}

/**
 * Universal Indexed Action Map (Zero site-specific selectors):
 * Walks main doc + open Shadow DOM + same-origin iframes and tags EVERY visible interactive
 * link, button, tab, menu item, and clickable card with `data-af-nav="E1..E180"`
 * (UniversalActionMap JSON; `paymentForm` / `postsAnswers` / `scope` from structure).
 */
export function buildUniversalActionMapScript(): string {
  return pageScriptCall(PAGE_ACTION_MAP)
}

/** Smoothly scroll to, briefly highlight, and click a tagged [data-af-nav="E#"] element.
 * When `preferSameTab` is true (used for LTI external-tool launches), rewrites target="_blank"
 * on links/forms to "_self" and captures blocked `window.open(url)` targets so Chrome's
 * pop-up blocker can never silently drop an external courseware launch! */
export function buildClickNavElementScript(
  elementId: string,
  opts?: { preferSameTab?: boolean }
): string {
  return pageScriptCall(PAGE_CLICK_NAV_ELEMENT, { targetId: elementId, preferSameTab: Boolean(opts?.preferSameTab) })
}
