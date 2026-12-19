/**
 * The sign-in probe (electron/.../browser/app-browser-start.ts `SIGN_IN_PROBE_SCRIPT`), run in every
 * frame of a tab: its address, whether it carries a password field, shown or not (through open
 * shadow roots and same-origin frames; other frames are read on their own), and the paths it links
 * to on its own origin. Never reads a field's value.
 */
export function signInProbe(): string {
  try {
    let found = false
    const scan = function (root: any, depth: number): void {
      if (!root || found || depth > 6) return
      try {
        if (root.querySelector('input[type=password]')) {
          found = true
          return
        }
      } catch (e) {}
      let all: any = []
      try {
        all = root.querySelectorAll('*')
      } catch (e) {}
      for (let j = 0; j < all.length && j < 20000 && !found; j++) {
        const a = all[j]
        if (a.shadowRoot) scan(a.shadowRoot, depth + 1)
        if (a.tagName === 'IFRAME' || a.tagName === 'FRAME') {
          try {
            if (a.contentDocument) scan(a.contentDocument, depth + 1)
          } catch (e) {}
        }
      }
    }
    scan(document, 0)
    const links: string[] = []
    const seen: Record<string, number> = {}
    try {
      const as = document.links
      for (let i = 0; i < as.length && links.length < 400; i++) {
        const l = as[i]
        if (l.origin === location.origin && l.pathname && !seen[l.pathname]) {
          seen[l.pathname] = 1
          links.push(l.pathname)
        }
      }
    } catch (e) {}
    return JSON.stringify({ url: String(location.href), pw: found, links: links })
  } catch (e) {
    return JSON.stringify({ url: String(location.href || ''), pw: false, links: [] })
  }
}
