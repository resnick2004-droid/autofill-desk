/**
 * Update check (PLAN.md G3): asks the update address for the newest version and compares it with
 * this one. The address holds the files electron-builder publishes beside each release
 * (`latest-mac.yml`, `latest.yml`, `latest-linux.yml`), so the same address later serves an
 * installing updater once builds are signed (G2). Only the version file is asked for: the request
 * carries nothing about the student.
 *
 * No Electron import, so the tests call it directly.
 */
import type { UpdateCheckResult } from '@copilot/shared/diagnostics'

/**
 * The update address of this build: the newest release of the public releases repository, which
 * holds only installers and version files, apart from the source repository. GitHub answers
 * `/releases/latest/download/<file>` with the newest release's file. `AUTOFILL_UPDATE_FEED_URL`
 * stands in for it in tests and release rehearsals. electron-builder.yml names the same address.
 */
export const UPDATE_FEED_URL = 'https://github.com/resnick2004-droid/autofill-desk-releases/releases/latest/download/'

const CHECK_TIMEOUT_MS = 8000
/** A version file is a few hundred bytes; anything far larger is not one. */
const MAX_FEED_BYTES = 64 * 1024

export type FetchLike = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{
  ok: boolean
  status: number
  /** Where the answer came from after any redirect */
  url?: string
  headers?: { get: (name: string) => string | null }
  text: () => Promise<string>
}>

/** https, or http only to this computer (tests, a local release folder). null when it is neither. */
export function cleanFeedUrl(raw: string | undefined): string | null {
  const t = (raw || '').trim()
  if (!t) return null
  try {
    const u = new URL(t)
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.username || u.password || u.search || u.hash) return null
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
    return u.href.endsWith('/') ? u.href : u.href + '/'
  } catch {
    return null
  }
}

/** The version file electron-builder writes for this platform. */
export function feedFileFor(platform: string): string {
  if (platform === 'darwin') return 'latest-mac.yml'
  if (platform === 'linux') return 'latest-linux.yml'
  return 'latest.yml'
}

export interface FeedRelease {
  version: string
  /** The download, relative to the feed (or absolute) */
  path?: string
  releaseDate?: string
  /** Every download the version file lists (installers and update archives) */
  files: string[]
}

/** The top-level `version`, `path` and `releaseDate` of a version file. null without a version. */
export function parseFeed(yml: string): FeedRelease | null {
  const top: Record<string, string> = {}
  for (const line of yml.split(/\r?\n/)) {
    const m = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line)
    if (m && !(m[1] in top)) top[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  const parsed = parseVersion(top.version || '')
  if (!parsed) return null
  // Rebuilt from its parts: the version is shown to the student and in a system notice
  const files: string[] = []
  for (const m of yml.matchAll(/^\s+-\s+url:\s*(.*?)\s*$/gm)) files.push(m[1].replace(/^(['"])(.*)\1$/, '$2'))
  return { version: parsed.shown, path: top.path || undefined, releaseDate: top.releaseDate || undefined, files }
}

/**
 * The installer a student opens on a Mac: the .dmg built for their processor. The Mac version
 * file's own `path` is an update archive, which is not something to double-click; on Windows it
 * is already the installer.
 */
export function installerFor(files: string[], platform: string, arch: string | undefined): string | undefined {
  if (platform !== 'darwin') return undefined
  const dmgs = files.filter((f) => /\.dmg$/i.test(f))
  const arm = (f: string) => /arm64/i.test(f)
  return dmgs.find((f) => arm(f) === (arch === 'arm64')) ?? dmgs[0]
}

/** Longest version shown; a version file's own text past it is not a version. */
const MAX_VERSION_CHARS = 40

function parseVersion(v: string): { nums: number[]; pre: boolean; shown: string } | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(-[0-9A-Za-z.-]{1,20})?(\+[0-9A-Za-z.-]*)?$/.exec(v.trim())
  if (!m) return null
  const shown = `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] || ''}`
  if (shown.length > MAX_VERSION_CHARS) return null
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: Boolean(m[4]), shown }
}

/** > 0 when `a` is newer. A pre-release is older than the same version without one. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i]
  if (pa.pre !== pb.pre) return pa.pre ? -1 : 1
  return 0
}

export interface UpdateCheckOptions {
  feedUrl: string | undefined
  currentVersion: string
  platform: string
  /** process.arch: picks the Mac installer built for this processor */
  arch?: string
  fetchImpl: FetchLike
  now?: () => Date
  timeoutMs?: number
}

export interface UpdateCheckOutcome {
  result: UpdateCheckResult
  /** The newer version's download, only with status 'newer' */
  downloadUrl?: string
}

export async function checkForUpdate(opts: UpdateCheckOptions): Promise<UpdateCheckOutcome> {
  const currentVersion = opts.currentVersion
  const feed = cleanFeedUrl(opts.feedUrl)
  if (!feed) return { result: { status: 'not-set-up', currentVersion } }
  const checkedAt = (opts.now ? opts.now() : new Date()).toISOString()
  const unreachable: UpdateCheckOutcome = { result: { status: 'unreachable', currentVersion, checkedAt } }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? CHECK_TIMEOUT_MS)
  let release: FeedRelease | null = null
  try {
    const res = await opts.fetchImpl(feed + feedFileFor(opts.platform), {
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' }
    })
    if (!res.ok) return unreachable
    // A redirect may end only where the address itself could be (https, or http on this computer)
    if (res.url && !cleanFeedUrl(new URL('./', res.url).href)) return unreachable
    const declared = Number(res.headers?.get('content-length') || 0)
    if (declared > MAX_FEED_BYTES) return unreachable
    const body = await res.text()
    if (body.length > MAX_FEED_BYTES) return unreachable
    release = parseFeed(body)
  } catch {
    return unreachable
  } finally {
    clearTimeout(timer)
  }
  if (!release) return unreachable
  if (compareVersions(release.version, currentVersion) <= 0) {
    return { result: { status: 'current', currentVersion, latestVersion: release.version, checkedAt } }
  }
  return {
    result: { status: 'newer', currentVersion, latestVersion: release.version, releaseDate: release.releaseDate, checkedAt },
    downloadUrl: downloadUrlFor(feed, installerFor(release.files, opts.platform, opts.arch) ?? release.path)
  }
}

/** The download under the update address itself; the address when the file names anything else. */
function downloadUrlFor(feed: string, path: string | undefined): string {
  if (!path) return feed
  try {
    const u = new URL(path, feed)
    // Not just the same site: the feed's site hosts every repository, so a path like ../../other/repo
    // must not be offered.
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.href.startsWith(feed) ? u.href : feed
  } catch {
    return feed
  }
}
