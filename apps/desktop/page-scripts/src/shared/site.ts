/**
 * The registrable site of an address, inside a page. The same rule as the app's own
 * (electron/.../browser/app-browser-start.ts `registrableSite`, which a page script cannot import):
 * the last two labels of the host, three when the host ends in a two-letter country code under a
 * short second level ("x.ac.uk", "x.edu.au"); an IP address or a one-label host is its own site.
 * '' when the address is not a web address. A unit check keeps the two in step
 * (scripts/tests/change-request.test.ts).
 */
export function afRegistrableSite(url: string): string {
  let host = ''
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    host = u.hostname.toLowerCase().replace(/\.$/, '')
  } catch (e) {
    return ''
  }
  if (!host) return ''
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(':') !== -1 || host.charAt(0) === '[' || host.indexOf('.') === -1) return host
  const labels = host.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1]
  const second = labels[labels.length - 2]
  const keep = tld.length === 2 && second.length <= 3 ? 3 : 2
  return labels.slice(-keep).join('.')
}

/** Whether two addresses are on the same registrable site. */
export function afSameSite(a: string, b: string): boolean {
  const sa = afRegistrableSite(a)
  return Boolean(sa) && sa === afRegistrableSite(b)
}
