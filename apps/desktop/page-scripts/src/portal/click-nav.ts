/**
 * Scrolls to, briefly outlines and clicks the control the action map stamped `data-af-nav="<id>"`
 * (document, open shadow roots, same-origin frames). With `preferSameTab` (external-tool launches) it
 * first turns `target="_blank"` on the link, its form and the document's forms into `_self` and
 * records the address of a `window.open` the click makes, so a pop-up blocker cannot silently drop
 * the launch. Returns `{ok,label,href,openedUrl}` or `{ok:false,reason}` as JSON.
 */
import { AF_NAV_ATTR } from '../shared/attributes'

/** Arguments passed by `buildClickNavElementScript()` (portal/mission/page-scripts.ts) as a JSON literal. */
export interface ClickNavArgs {
  targetId: string
  preferSameTab: boolean
}

function findIn(root: any, targetId: string): any {
  if (!root || !root.querySelector) return null
  const hit = root.querySelector('[' + AF_NAV_ATTR + '="' + targetId + '"]')
  if (hit) return hit
  const all = root.querySelectorAll('*')
  for (let i = 0; i < all.length; i++) {
    const el = all[i]
    if (el.shadowRoot) {
      const sh = findIn(el.shadowRoot, targetId)
      if (sh) return sh
    }
    if (el.tagName === 'IFRAME') {
      try {
        if (el.contentDocument) {
          const fh = findIn(el.contentDocument, targetId)
          if (fh) return fh
        }
      } catch (e) {}
    }
  }
  return null
}

export function clickNavElement(args: ClickNavArgs): string {
  const targetId = args.targetId
  const preferSameTab = args.preferSameTab
  const el = findIn(document, targetId)
  if (!el) return JSON.stringify({ ok: false, reason: 'Element no longer on page' })
  try {
    const win: any = (el.ownerDocument && el.ownerDocument.defaultView) || window
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const prevOutline = el.style.outline
    el.style.outline = '2px solid #5b8cff'
    setTimeout(function () {
      try {
        el.style.outline = prevOutline
      } catch (e) {}
    }, 500)

    let openedUrl = ''
    const origOpen = win.open
    if (preferSameTab) {
      // Avoid the pop-up blocker on non-user-gesture clicks by steering _blank links/forms into this tab
      if (el.tagName === 'A' && el.getAttribute('target') && el.getAttribute('target').toLowerCase() === '_blank') {
        el.setAttribute('target', '_self')
      }
      const form = el.closest ? el.closest('form') : null
      if (form && form.getAttribute('target') && form.getAttribute('target').toLowerCase() === '_blank') {
        form.setAttribute('target', '_self')
      }
      try {
        ;(el.ownerDocument || document).querySelectorAll('form[target="_blank"]').forEach(function (f: Element) {
          f.setAttribute('target', '_self')
        })
      } catch (e) {}

      try {
        win.open = function (u: unknown) {
          if (u) {
            try {
              openedUrl = new URL(String(u), win.location.href).href
            } catch (e) {
              openedUrl = String(u)
            }
          }
          let res = null
          try {
            res = origOpen.apply(win, arguments)
          } catch (e) {}
          return res
        }
      } catch (e) {}
    }

    const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80)
    const href = el.tagName === 'A' && el.href && /^https?:\/\//i.test(el.href) ? el.href : ''

    el.focus && el.focus()
    el.click()
    if (preferSameTab && origOpen) {
      try {
        win.open = origOpen
      } catch (e) {}
    }

    return JSON.stringify({ ok: true, label: label, href: href, openedUrl: openedUrl })
  } catch (e: any) {
    return JSON.stringify({ ok: false, reason: String((e && e.message) || e) })
  }
}
