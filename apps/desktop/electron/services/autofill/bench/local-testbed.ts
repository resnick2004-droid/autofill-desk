/**
 * Test bed only (docs/live-testing.md "Canvas test bed").
 *
 * A portal that runs on this machine is plain http on a loopback name. The app's rules for a
 * school address (https only: Settings, the sign-in window) are not loosened for it. Instead the
 * dev harness may load ONE address of such a portal in an app-browser tab that is never shown —
 * how a test student's session starts from the portal's own one-time session address, with no
 * password typed — and only in an app started on its own data folder, never the student's.
 */

/**
 * The address to load, or null when the request is not for a test bed: the app is not on its own
 * data folder, or the address is anything but plain http on this machine. Pure.
 */
export function localTestbedAddress(raw: unknown, isolatedDataDir: string | undefined): string | null {
  if (!isolatedDataDir || !isolatedDataDir.trim()) return null
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:') return null
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null
    if (u.username || u.password) return null
    return u.href
  } catch {
    return null
  }
}
