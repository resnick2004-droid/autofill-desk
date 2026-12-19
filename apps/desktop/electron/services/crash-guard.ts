/**
 * Electron Crash Guard & Sanitized Diagnostics (`services/crash-guard.ts`).
 *
 * Self-contained stability layer ready to hook into `main.ts`:
 * - Captures uncaught exceptions, unhandled promise rejections, and attached WebContents crashes /
 *   unresponsive hangs with bounded crash-loop recovery.
 * - Redacts all API keys, Bearer/Basic auth headers, URL query strings/fragments, URL userinfo,
 *   and macOS/Windows/Linux home-directory usernames before anything hits disk or leaves the app.
 * - Writes atomic, owner-only (`0o600`) crash logs with automatic rotation (`maxFiles`, `maxFileBytes`).
 * - Builds sanitized problem reports suitable for "Report a Problem" without leaking secrets or
 *   student text.
 *
 * Imports Electron types only (`import type`), so unit tests run directly under plain Node.
 */
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { WebContents } from 'electron'

export const DEFAULT_MAX_CRASH_FILES = 15
export const DEFAULT_MAX_CRASH_FILE_BYTES = 256 * 1024

const CRASH_FILE_PREFIX = 'crash-'
const CRASH_FILE_SUFFIX = '.log'
const MAX_REPORT_CRASH_FILES = 5
const MAX_REPORT_CRASH_EXCERPT_BYTES = 4 * 1024
const MAX_REPORT_RECENT_LOG_LINES = 60
const MAX_REPORT_LOG_LINE_CHARS = 400
const MAX_REPORT_TOTAL_BYTES = 32 * 1024
const MAX_AUTO_RELOADS_PER_WINDOW = 3
const AUTO_RELOAD_WINDOW_MS = 60_000

let writeSequence = 0

export interface CrashGuardOptions {
  logDir: string
  maxFiles?: number
  maxFileBytes?: number
  onFatal?: (summary: string) => void
  appVersion?: string
}

export interface CrashGuardHandle {
  uninstall(): void
  recordEvent(kind: string, err: unknown): string | null
  attachWebContents(wc: WebContents, label: string, onRecover?: () => void): () => void
}

export interface SanitizedProblemReportOptions {
  logDir: string
  appVersion: string
  recentLogs?: string[]
}

/**
 * Strips credentials, API keys, authorization tokens, URL query strings/tokens, and OS home
 * directory usernames from arbitrary diagnostic text. Idempotent and safe on any input.
 */
export function redactCrashText(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return ''

  let out = text

  // 1. Authorization headers / bearer & basic tokens (before generic key rules)
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
  out = out.replace(/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, '$1[REDACTED]')
  out = out.replace(
    /\b((?:x-api-key|x-goog-api-key|x-auth-token|authorization)"?\s*[:=]\s*"?)(?!Bearer\b|Basic\b)[^\s"',;}\r\n]{6,}/gi,
    '$1[REDACTED]'
  )
  out = out.replace(/\b((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')

  // 2. Provider & hosted API keys
  // Gemini / Google API keys (AIza...)
  out = out.replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[REDACTED_KEY]')
  // Anthropic (sk-ant-...) & OpenRouter (sk-or-...) & OpenAI scoped (sk-proj-..., sk-svcacct-...)
  out = out.replace(/\bsk-(?:ant|or|proj|svcacct|live|test)-[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_KEY]')
  // Generic OpenAI-style secret keys (sk-...)
  out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]')
  // AutoFill Desk hosted keys (afd_live_..., afd_test_...)
  out = out.replace(/\bafd_(?:live|test)_[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_KEY]')

  // 3. URL credentials (https://user:pass@host) and URL query strings / hash fragments
  out = out.replace(/\b((?:https?|wss?):\/\/)([^@\s"'<>`()[\]{}]+)@/gi, '$1[REDACTED]@')
  out = out.replace(
    /\b((?:https?|wss?):\/\/[^\s"'<>`()[\]{}?#]+)[?#][^\s"'<>`()[\]{}]+/gi,
    '$1'
  )

  // 4. OS home directory usernames (Windows double-escaped JSON, Windows backslash, Windows forward-slash, macOS, Linux)
  out = out.replace(/([A-Za-z]:\\\\Users\\\\)([^\\\s"'<>`()[\]{}:;,]+)/gi, '$1<redacted>')
  out = out.replace(/([A-Za-z]:\\Users\\)([^\\\s"'<>`()[\]{}:;,]+)/gi, '$1<redacted>')
  out = out.replace(/([A-Za-z]:\/Users\/)([^/\s"'<>`()[\]{}:;,]+)/gi, '$1<redacted>')
  out = out.replace(/\/Users\/([^/\s"'<>`()[\]{}:;,]+)/g, '/Users/<redacted>')
  out = out.replace(/\/home\/([^/\s"'<>`()[\]{}:;,]+)/g, '/home/<redacted>')

  return out
}

/**
 * Scrubs common student-authored content fields from structured diagnostic log lines while
 * preserving operational metadata (event names, statuses, error codes, timings).
 */
function scrubStudentTextFields(line: string): string {
  // Scrub JSON string properties likely to carry student writing, prompts, or OCR content
  const contentKeys =
    'studentText|essay|draft|answer|answers|submission|responseText|documentText|ocrText|promptText|bodyText|userMessage'
  let out = line.replace(
    new RegExp(`("(?:${contentKeys})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'),
    '$1"[REDACTED_CONTENT]"'
  )
  // Also scrub plain `key=...` student content fields if present
  out = out.replace(
    new RegExp(`\\b((?:${contentKeys})\\s*=\\s*)[^\\r\\n]{20,}`, 'gi'),
    '$1[REDACTED_CONTENT]'
  )
  if (out.length > MAX_REPORT_LOG_LINE_CHARS) {
    out = `${out.slice(0, MAX_REPORT_LOG_LINE_CHARS)}… [truncated]`
  }
  return out
}

function serializeUnknownError(err: unknown): { summary: string; detail: string } {
  if (err instanceof Error) {
    const name = err.name || 'Error'
    const message = err.message || '(no message)'
    const code = (err as NodeJS.ErrnoException).code
    const parts: string[] = [
      `Error: ${name}: ${message}`,
      ...(code ? [`Code: ${String(code)}`] : [])
    ]
    if (err.stack) {
      parts.push('', 'Stack:', err.stack)
    }
    const cause = (err as Error & { cause?: unknown }).cause
    if (cause !== undefined) {
      const causeSerialized = serializeUnknownError(cause)
      parts.push('', 'Cause:', causeSerialized.detail)
    }
    return {
      summary: `${name}: ${message}`,
      detail: parts.join('\n')
    }
  }

  if (typeof err === 'string') {
    return {
      summary: err.split(/\r?\n/, 1)[0] || '(empty error string)',
      detail: err
    }
  }

  if (err && typeof err === 'object') {
    try {
      const json = JSON.stringify(err, null, 2)
      const record = err as Record<string, unknown>
      const label =
        typeof record.message === 'string'
          ? record.message
          : typeof record.reason === 'string'
            ? record.reason
            : json.slice(0, 160)
      return {
        summary: label,
        detail: json
      }
    } catch {
      const fallback = String(err)
      return { summary: fallback, detail: fallback }
    }
  }

  const text = String(err)
  return { summary: text, detail: text }
}

function truncateUtf8ToBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text

  const notice = `\n[... truncated to ${maxBytes} bytes]\n`
  const noticeBytes = Buffer.byteLength(notice, 'utf8')
  const budget = Math.max(0, maxBytes - noticeBytes)
  if (budget === 0) return notice.slice(0, maxBytes)

  // Walk back past any incomplete multi-byte UTF-8 continuation bytes
  let end = budget
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1
  }
  return `${buf.subarray(0, end).toString('utf8')}${notice}`
}

function sanitizeKindSlug(kind: string): string {
  const slug = String(kind || 'event')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug || 'event'
}

interface CrashFileEntry {
  name: string
  path: string
  mtimeMs: number
  size: number
}

function listCrashLogFiles(logDir: string): CrashFileEntry[] {
  if (!existsSync(logDir)) return []
  try {
    const entries: CrashFileEntry[] = []
    for (const name of readdirSync(logDir)) {
      if (!name.startsWith(CRASH_FILE_PREFIX) || !name.endsWith(CRASH_FILE_SUFFIX)) continue
      const fullPath = join(logDir, name)
      try {
        const st = statSync(fullPath)
        if (!st.isFile()) continue
        entries.push({ name, path: fullPath, mtimeMs: st.mtimeMs, size: st.size })
      } catch {
        // Ignore racing or inaccessible entries
      }
    }
    // Sort oldest first; tie-break by filename ascending for deterministic rotation
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
    return entries
  } catch {
    return []
  }
}

function rotateCrashLogs(logDir: string, maxFiles: number): void {
  const files = listCrashLogFiles(logDir)
  if (files.length <= maxFiles) return
  const excess = files.length - maxFiles
  for (let i = 0; i < excess; i += 1) {
    try {
      unlinkSync(files[i].path)
    } catch {
      // Non-fatal rotation cleanup failure
    }
  }
}

function writeAtomicSecureFile(logDir: string, fileName: string, content: string): string | null {
  const targetPath = join(logDir, fileName)
  const tmpPath = join(logDir, `.${fileName}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(tmpPath, 0o600)
    } catch {
      // Windows does not support POSIX chmod bits; ignore
    }
    renameSync(tmpPath, targetPath)
    return targetPath
  } catch {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Ignore cleanup failure
    }
    return null
  }
}

/**
 * Installs process-level crash and rejection guards plus WebContents crash/unresponsive recovery.
 * Returns a handle whose `uninstall()` cleanly detaches every listener installed by this call.
 */
export function installCrashGuard(opts: CrashGuardOptions): CrashGuardHandle {
  const logDir = opts.logDir
  const maxFiles = Math.max(1, Math.floor(opts.maxFiles ?? DEFAULT_MAX_CRASH_FILES))
  const maxFileBytes = Math.max(1024, Math.floor(opts.maxFileBytes ?? DEFAULT_MAX_CRASH_FILE_BYTES))
  const appVersion = opts.appVersion ?? 'unknown'

  let uninstalled = false
  const webContentsDetachers = new Set<() => void>()

  const recordEvent = (kind: string, err: unknown): string | null => {
    try {
      const now = new Date()
      const iso = now.toISOString()
      const stamp = iso.replace(/[:.]/g, '-')
      writeSequence = (writeSequence + 1) % 10_000
      const seq = String(writeSequence).padStart(4, '0')
      const slug = sanitizeKindSlug(kind)
      const fileName = `${CRASH_FILE_PREFIX}${stamp}-${seq}-${slug}${CRASH_FILE_SUFFIX}`

      const { detail } = serializeUnknownError(err)
      const rawReport = [
        `Timestamp: ${iso}`,
        `Kind: ${kind}`,
        `AppVersion: ${appVersion}`,
        `Platform: ${process.platform} (${process.arch})`,
        `Node: ${process.version}`,
        `PID: ${process.pid}`,
        '',
        detail,
        ''
      ].join('\n')

      const redacted = redactCrashText(rawReport)
      const bounded = truncateUtf8ToBytes(redacted, maxFileBytes)
      const writtenPath = writeAtomicSecureFile(logDir, fileName, bounded)
      if (writtenPath) {
        rotateCrashLogs(logDir, maxFiles)
      }
      return writtenPath
    } catch {
      return null
    }
  }

  const onUncaughtException = (err: Error): void => {
    recordEvent('uncaughtException', err)
    if (opts.onFatal) {
      const { summary } = serializeUnknownError(err)
      const safeSummary = redactCrashText(`uncaughtException: ${summary}`).slice(0, 300)
      try {
        opts.onFatal(safeSummary)
      } catch {
        // Never re-throw from fatal callback
      }
    }
  }

  const onUnhandledRejection = (reason: unknown): void => {
    recordEvent('unhandledRejection', reason)
  }

  process.on('uncaughtException', onUncaughtException)
  process.on('unhandledRejection', onUnhandledRejection)

  const attachWebContents = (
    wc: WebContents,
    label: string,
    onRecover?: () => void
  ): (() => void) => {
    let detached = false
    const recentReloads: number[] = []

    const safeUrl = (): string => {
      try {
        return typeof wc.getURL === 'function' ? redactCrashText(wc.getURL()) : ''
      } catch {
        return ''
      }
    }

    const onRenderProcessGone = (
      _event: Electron.Event,
      details: Electron.RenderProcessGoneDetails
    ): void => {
      if (details?.reason === 'clean-exit') return
      recordEvent('render-process-gone', {
        label,
        reason: details?.reason ?? 'unknown',
        exitCode: details?.exitCode ?? null,
        url: safeUrl()
      })

      if (onRecover) {
        try {
          onRecover()
        } catch {
          // Non-fatal recovery callback error
        }
        return
      }

      // Default bounded recovery: reload non-destroyed WebContents if not in a tight crash loop
      if (details?.reason !== 'killed') {
        const now = Date.now()
        while (recentReloads.length > 0 && now - recentReloads[0] > AUTO_RELOAD_WINDOW_MS) {
          recentReloads.shift()
        }
        if (recentReloads.length < MAX_AUTO_RELOADS_PER_WINDOW) {
          recentReloads.push(now)
          try {
            if (typeof wc.isDestroyed === 'function' ? !wc.isDestroyed() : true) {
              if (typeof wc.reload === 'function') wc.reload()
            }
          } catch {
            // Non-fatal reload error
          }
        }
      }
    }

    const onUnresponsive = (): void => {
      recordEvent('renderer-unresponsive', {
        label,
        url: safeUrl()
      })
      if (onRecover) {
        try {
          onRecover()
        } catch {
          // Non-fatal recovery callback error
        }
      }
    }

    const detach = (): void => {
      if (detached) return
      detached = true
      webContentsDetachers.delete(detach)
      try {
        wc.removeListener('render-process-gone', onRenderProcessGone)
        wc.removeListener('unresponsive', onUnresponsive)
        wc.removeListener('destroyed', detach)
      } catch {
        // WebContents may already be torn down
      }
    }

    wc.on('render-process-gone', onRenderProcessGone)
    wc.on('unresponsive', onUnresponsive)
    wc.on('destroyed', detach)
    webContentsDetachers.add(detach)

    return detach
  }

  const uninstall = (): void => {
    if (uninstalled) return
    uninstalled = true
    process.removeListener('uncaughtException', onUncaughtException)
    process.removeListener('unhandledRejection', onUnhandledRejection)
    for (const detach of Array.from(webContentsDetachers)) {
      detach()
    }
    webContentsDetachers.clear()
  }

  return {
    uninstall,
    recordEvent,
    attachWebContents
  }
}

/**
 * Builds a shareable, strictly sanitized plain-text problem report from recent crash logs and
 * optional operational log lines. Guaranteed to strip API keys, Bearer/Basic tokens, URL query
 * strings/tokens, home-directory usernames, and structured student text fields.
 */
export function buildSanitizedProblemReport(opts: SanitizedProblemReportOptions): string {
  const lines: string[] = [
    '=== AutoFill Desk Sanitized Problem Report ===',
    `Generated: ${new Date().toISOString()}`,
    `App Version: ${opts.appVersion || 'unknown'}`,
    `Platform: ${process.platform} (${process.arch})`,
    `Node: ${process.version}`,
    ''
  ]

  // Include most recent crash reports (newest first)
  const crashFiles = listCrashLogFiles(opts.logDir)
  lines.push(`--- Recent Crash Reports (${crashFiles.length} total on disk) ---`)
  if (crashFiles.length === 0) {
    lines.push('No crash logs recorded.')
  } else {
    const selected = crashFiles.slice(-MAX_REPORT_CRASH_FILES).reverse()
    for (const file of selected) {
      lines.push(`[${file.name}] (${file.size} bytes)`)
      try {
        const raw = readFileSync(file.path, 'utf8')
        const scrubbed = raw
          .split(/\r?\n/)
          .map((l) => scrubStudentTextFields(l))
          .join('\n')
        lines.push(truncateUtf8ToBytes(scrubbed.trim(), MAX_REPORT_CRASH_EXCERPT_BYTES))
      } catch {
        lines.push('(unreadable crash log)')
      }
      lines.push('')
    }
  }

  if (Array.isArray(opts.recentLogs) && opts.recentLogs.length > 0) {
    const tail = opts.recentLogs.slice(-MAX_REPORT_RECENT_LOG_LINES)
    lines.push(`--- Recent Operational Logs (last ${tail.length}) ---`)
    for (const entry of tail) {
      const singleLine = String(entry ?? '').replace(/\r?\n/g, ' | ').trim()
      if (!singleLine) continue
      lines.push(scrubStudentTextFields(singleLine))
    }
    lines.push('')
  }

  // Defense-in-depth final redaction pass across the entire assembled report
  const sanitized = redactCrashText(lines.join('\n'))
  return truncateUtf8ToBytes(sanitized, MAX_REPORT_TOTAL_BYTES)
}
