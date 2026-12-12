/**
 * The AI course navigator's page reads (electron/.../portal/fallback/ai-course-navigator.ts):
 * `navigatorSnapshot` lists the page's clickable elements (links, buttons, expanders, tabs; main
 * region first, then the page, then site menus; at most 140), numbers them by stamping
 * `data-af-nav="<n>"` (earlier stamps cleared) and returns them with the page's text;
 * `navigatorClick` clicks the element stamped with the number asked for. The navigator decides which
 * element may be clicked (its read-only safety gate); this code only stamps and clicks.
 */
import { AF_NAV_ATTR } from '../shared/attributes'
import { collectShadowRoots } from './roots'

const MAX = 140
const SEL =
  'a[href], button, summary, input[type="submit"], input[type="button"], [role="button"], [role="link"], [role="treeitem"], [role="tab"], [role="menuitem"], [aria-expanded], [onclick]'

interface NavCandidate {
  el: any
  label: string
  href: string
  kind: string
  region: string
  submit: boolean
  expanded: string
  context: string
  i?: number
}

function clean(s: unknown): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

function firstLine(el: any): string {
  const lines = String(el.innerText || el.textContent || '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = clean(lines[i])
    if (t) return t
  }
  return ''
}

function visible(el: any): boolean {
  try {
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none'
  } catch (e) {
    return false
  }
}

export function navigatorSnapshot(): string {
  const roots = collectShadowRoots()
  roots.forEach(function (r) {
    try {
      r.querySelectorAll('[' + AF_NAV_ATTR + ']').forEach(function (e: any) {
        e.removeAttribute(AF_NAV_ATTR)
      })
    } catch (e) {}
  })
  const mainRoot: any = document.querySelector('main, [role="main"]')
  let items: NavCandidate[] = []
  const seen: Record<string, number> = {}
  roots.forEach(function (root) {
    root.querySelectorAll(SEL).forEach(function (el: any) {
      if (items.length >= 500 || !visible(el)) return
      const img = el.querySelector ? el.querySelector('img[alt]') : null
      let label =
        clean(el.getAttribute('aria-label') || '') ||
        firstLine(el) ||
        clean(el.getAttribute('title') || '') ||
        clean(el.value || '') ||
        clean(img ? img.alt : '')
      if (!label || label.length < 2) return
      label = label.slice(0, 100)
      const rawHref = el.tagName === 'A' ? el.getAttribute('href') || '' : ''
      let href = ''
      if (rawHref && rawHref !== '#' && !/^javascript:/i.test(rawHref)) {
        try {
          href = new URL(rawHref, location.href).href
        } catch (e) {}
      }
      const key = label.toLowerCase() + '|' + href
      if (seen[key]) return
      seen[key] = 1
      const type = (el.getAttribute('type') || '').toLowerCase()
      const submit = (el.tagName === 'INPUT' && type === 'submit') || (el.tagName === 'BUTTON' && !!el.form && (type === '' || type === 'submit'))
      const role = el.getAttribute('role') || ''
      const kind = href
        ? 'link'
        : el.hasAttribute('aria-expanded') || role === 'treeitem' || el.tagName === 'SUMMARY'
          ? 'expander'
          : role === 'tab'
            ? 'tab'
            : 'button'
      const region = el.closest('header, nav, [role="navigation"], [role="banner"]') ? 'nav' : mainRoot && mainRoot.contains(el) ? 'main' : 'page'
      let context = ''
      const sec = el.closest('details, li, section, [role="region"], [role="group"]')
      if (sec && sec.parentElement) {
        const holder = sec.parentElement.closest('details, li, section, [role="region"], [role="group"]') || sec
        const h = holder.querySelector('summary, h1, h2, h3, h4, [role="heading"]')
        if (h && h !== el) context = firstLine(h).slice(0, 60)
      }
      items.push({
        el: el,
        label: label,
        href: href,
        kind: kind,
        region: region,
        submit: submit,
        expanded: el.getAttribute('aria-expanded') || '',
        context: context
      })
    })
  })
  const rank: Record<string, number> = { main: 0, page: 1, nav: 2 }
  items = items
    .map(function (it, i) {
      it.i = i
      return it
    })
    .sort(function (a, b) {
      return rank[a.region] - rank[b.region] || (a.i as number) - (b.i as number)
    })
    .slice(0, MAX)
  const out = items.map(function (it, idx) {
    it.el.setAttribute(AF_NAV_ATTR, String(idx + 1))
    return {
      n: idx + 1,
      label: it.label,
      href: it.href,
      kind: it.kind,
      region: it.region,
      submit: it.submit,
      expanded: it.expanded,
      context: it.context
    }
  })
  const main: any = mainRoot || document.body
  return JSON.stringify({ url: location.href, title: document.title || '', text: clean(main ? main.innerText || '' : '').slice(0, 1200), items: out })
}

export interface NavigatorClickArgs {
  /** The element's number (the value of `data-af-nav`) */
  want: string
}

export function navigatorClick(args: NavigatorClickArgs): string {
  const want = args.want
  const roots = collectShadowRoots()
  for (let r = 0; r < roots.length; r++) {
    const el = roots[r].querySelector('[' + AF_NAV_ATTR + '="' + want + '"]')
    if (el) {
      try {
        el.scrollIntoView({ block: 'center' })
      } catch (e) {}
      el.click()
      return 'clicked'
    }
  }
  return 'missing'
}
