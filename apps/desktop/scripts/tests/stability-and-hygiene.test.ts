/**
 * Unit tests for Track D — Production App Icons, Crash Guard & Sanitized Diagnostics, and
 * Semester Storage Hygiene.
 *
 * Self-contained and pure-Node runnable (zero network/API calls, zero runtime Electron imports):
 *   npx esbuild apps/desktop/scripts/tests/stability-and-hygiene.test.ts --bundle --platform=node --external:electron --outfile=apps/desktop/out/stability-and-hygiene.test.cjs && node apps/desktop/out/stability-and-hygiene.test.cjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { WebContents } from 'electron'
import {
  buildSanitizedProblemReport,
  installCrashGuard,
  redactCrashText
} from '../../electron/services/crash-guard'
import {
  inspectStorageFootprint,
  PROTECTED_USER_DATA_ENTRIES,
  pruneManagedStorage
} from '../../electron/services/autofill/storage/storage-hygiene'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function findDesktopBuildDir(): string {
  const candidates = [
    resolve(__dirname, '..', 'build'),
    resolve(__dirname, '..', '..', 'build'),
    join(process.cwd(), 'apps', 'desktop', 'build'),
    join(process.cwd(), 'build')
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'icon.png'))) return dir
  }
  throw new Error(`Could not locate apps/desktop/build containing icon.png. Checked: ${candidates.join(', ')}`)
}

function testAppIcons(): void {
  const buildDir = findDesktopBuildDir()

  // 1. Canonical SVG source
  const svgPath = join(buildDir, 'icon.svg')
  assert.ok(existsSync(svgPath), 'icon.svg must exist')
  const svg = readFileSync(svgPath, 'utf8')
  assert.match(svg, /<svg\b[^>]*viewBox="0 0 1024 1024"/, 'icon.svg should declare 1024x1024 viewBox')

  // 2. 1024x1024 RGBA PNG
  const pngPath = join(buildDir, 'icon.png')
  assert.ok(existsSync(pngPath), 'icon.png must exist')
  const png = readFileSync(pngPath)
  assert.ok(png.length > 10_000, `icon.png should be non-trivial size (got ${png.length}B)`)
  assert.deepEqual(png.subarray(0, 8), PNG_MAGIC, 'icon.png must have valid PNG magic header')
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR', 'icon.png first chunk must be IHDR')
  assert.equal(png.readUInt32BE(16), 1024, 'icon.png width must be 1024')
  assert.equal(png.readUInt32BE(20), 1024, 'icon.png height must be 1024')
  assert.equal(png[24], 8, 'icon.png bit depth should be 8')
  assert.equal(png[25], 6, 'icon.png color type should be 6 (RGBA)')

  // 3. macOS multi-resolution .icns
  const icnsPath = join(buildDir, 'icon.icns')
  assert.ok(existsSync(icnsPath), 'icon.icns must exist')
  const icns = readFileSync(icnsPath)
  assert.ok(icns.length > 50_000, `icon.icns should be non-trivial multi-res size (got ${icns.length}B)`)
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns', 'icon.icns must start with icns magic')
  assert.equal(icns.readUInt32BE(4), icns.length, 'icon.icns header length must match file size')
  let offset = 8
  const chunkTypes: string[] = []
  while (offset + 8 <= icns.length) {
    const type = icns.subarray(offset, offset + 4).toString('ascii')
    const len = icns.readUInt32BE(offset + 4)
    assert.ok(len >= 8 && offset + len <= icns.length, `icns chunk ${type} has valid length ${len}`)
    chunkTypes.push(type)
    offset += len
  }
  assert.equal(offset, icns.length, 'icon.icns chunks must cover entire file cleanly')
  assert.ok(chunkTypes.length >= 6, `icon.icns must contain multi-res chunks (found ${chunkTypes.join(', ')})`)
  assert.ok(chunkTypes.includes('ic10'), 'icon.icns must contain 1024x1024 (ic10) representation')

  // 4. Windows multi-size .ico (16, 32, 48, 64, 128, 256)
  const icoPath = join(buildDir, 'icon.ico')
  assert.ok(existsSync(icoPath), 'icon.ico must exist')
  const ico = readFileSync(icoPath)
  assert.deepEqual(
    ico.subarray(0, 4),
    Buffer.from([0x00, 0x00, 0x01, 0x00]),
    'icon.ico must start with 00 00 01 00 ICO header'
  )
  const entryCount = ico.readUInt16LE(4)
  assert.ok(entryCount >= 6, `icon.ico must embed at least 6 icon sizes (got ${entryCount})`)

  const embeddedSizes: number[] = []
  for (let i = 0; i < entryCount; i += 1) {
    const base = 6 + i * 16
    const w = ico[base] === 0 ? 256 : ico[base]
    const h = ico[base + 1] === 0 ? 256 : ico[base + 1]
    const bytesInRes = ico.readUInt32LE(base + 8)
    const imgOffset = ico.readUInt32LE(base + 12)
    assert.equal(w, h, `ICO entry ${i} must be square`)
    assert.ok(imgOffset + bytesInRes <= ico.length, `ICO entry ${i} bounds must fit inside file`)
    const frame = ico.subarray(imgOffset, imgOffset + bytesInRes)
    assert.deepEqual(frame.subarray(0, 8), PNG_MAGIC, `ICO entry ${i} (${w}x${h}) must embed valid PNG`)
    assert.equal(frame.readUInt32BE(16), w, `ICO entry ${i} PNG width matches directory`)
    assert.equal(frame.readUInt32BE(20), h, `ICO entry ${i} PNG height matches directory`)
    embeddedSizes.push(w)
  }
  for (const required of [16, 32, 48, 64, 128, 256]) {
    assert.ok(embeddedSizes.includes(required), `icon.ico must include ${required}x${required} size`)
  }
}

function testCrashRedaction(): void {
  const sample = [
    'Gemini key: AIzaSyD9876543210abcdefghijkLMNOPQ',
    'OpenAI key: sk-1234567890abcdefghijklmnop',
    'OpenAI proj: sk-proj-abc123def456ghi789',
    'Anthropic key: sk-ant-api03-secretvalue1234567890',
    'OpenRouter key: sk-or-v1-abcdef0123456789abcdef',
    'Hosted live: afd_live_9988776655aabbcc',
    'Hosted test: afd_test_11223344ddeeff',
    'Header: Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
    'Basic auth: Basic dXNlcjpwYXNzMTIzNDU=',
    'Custom key header: x-goog-api-key: superSecretHeaderValue999',
    'Cookie: session_id=topsecretcookie; csrf=xyz',
    'URL query: https://portal.school.edu/d2l/home?secret=1&token=xyz987#frag',
    'URL userinfo: https://student:mypass@lms.example.edu/api/v1?key=abc',
    'macOS path: at run (/Users/ryanresnick/Desktop/AutoFill/main.js:42:9)',
    'Windows path: at run (C:\\Users\\JaneDoe\\AppData\\Roaming\\AutoFill\\main.js:12:4)',
    'Windows JSON path: "C:\\\\Users\\\\JaneDoe\\\\Documents\\\\file.txt"',
    'Linux path: /home/alextest/projects/app.ts'
  ].join('\n')

  const redacted = redactCrashText(sample)

  // Every secret & PII token must be completely gone
  const forbidden = [
    'AIzaSyD9876543210abcdefghijkLMNOPQ',
    'sk-1234567890abcdefghijklmnop',
    'sk-proj-abc123def456ghi789',
    'sk-ant-api03-secretvalue1234567890',
    'sk-or-v1-abcdef0123456789abcdef',
    'afd_live_9988776655aabbcc',
    'afd_test_11223344ddeeff',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'dXNlcjpwYXNzMTIzNDU=',
    'superSecretHeaderValue999',
    'topsecretcookie',
    'secret=1',
    'token=xyz987',
    'student:mypass',
    'ryanresnick',
    'JaneDoe',
    'alextest'
  ]
  for (const leak of forbidden) {
    assert.ok(!redacted.includes(leak), `Redacted output leaked forbidden value: ${leak}`)
  }

  // Verify exact expected normalization forms
  assert.ok(redacted.includes('https://portal.school.edu/d2l/home'), 'URL origin + pathname should remain intact')
  assert.ok(redacted.includes('https://[REDACTED]@lms.example.edu/api/v1'), 'URL userinfo should be redacted and query stripped')
  assert.ok(redacted.includes('/Users/<redacted>/Desktop/AutoFill/main.js:42:9'), 'macOS username must become <redacted>')
  assert.ok(
    redacted.includes('C:\\Users\\<redacted>\\AppData\\Roaming\\AutoFill\\main.js:12:4'),
    'Windows username must become <redacted>'
  )
  assert.ok(
    redacted.includes('"C:\\\\Users\\\\<redacted>\\\\Documents\\\\file.txt"'),
    'JSON-escaped Windows username must become <redacted>'
  )
  assert.ok(redacted.includes('/home/<redacted>/projects/app.ts'), 'Linux username must become <redacted>')
  assert.ok(redacted.includes('Bearer [REDACTED]'), 'Bearer token should preserve scheme prefix')

  // Idempotency
  assert.equal(redactCrashText(redacted), redacted, 'redactCrashText must be idempotent')
  assert.equal(redactCrashText(''), '')
}

function testCrashGuardLoggingRotationAndRecovery(): void {
  const dir = mkdtempSync(join(tmpdir(), 'af-crash-guard-'))
  const logDir = join(dir, 'crash-logs')
  const fatalSummaries: string[] = []

  const beforeUncaught = process.listenerCount('uncaughtException')
  const beforeRejection = process.listenerCount('unhandledRejection')

  const guard = installCrashGuard({
    logDir,
    maxFiles: 4,
    maxFileBytes: 2048,
    appVersion: '1.2.3-test',
    onFatal: (summary) => fatalSummaries.push(summary)
  })

  try {
    assert.equal(process.listenerCount('uncaughtException'), beforeUncaught + 1)
    assert.equal(process.listenerCount('unhandledRejection'), beforeRejection + 1)

    // Write a crash event containing secrets, query tokens, and home paths
    const secretErr = new Error(
      'Failed request to https://api.lms.edu/v2/items?auth=secret999 with AIzaSySecretKey1234567890 at /Users/student1/app.ts'
    )
    const writtenPath = guard.recordEvent('uncaughtException', secretErr)
    assert.ok(writtenPath && existsSync(writtenPath), 'Crash log file must be created')

    const content = readFileSync(writtenPath, 'utf8')
    assert.match(content, /AppVersion: 1\.2\.3-test/)
    assert.match(content, /https:\/\/api\.lms\.edu\/v2\/items/)
    assert.ok(!content.includes('secret999'), 'Crash log must not contain URL query secret')
    assert.ok(!content.includes('AIzaSySecretKey1234567890'), 'Crash log must not contain API key')
    assert.ok(!content.includes('student1'), 'Crash log must not contain macOS username')
    assert.ok(content.includes('/Users/<redacted>/app.ts'))

    // POSIX mode 0o600 check
    if (process.platform !== 'win32') {
      const mode = statSync(writtenPath).mode & 0o777
      assert.equal(mode, 0o600, `Crash log mode should be 0o600 (got 0o${mode.toString(8)})`)
    }

    // Max file bytes cap check (with multi-byte UTF-8)
    const oversized = guard.recordEvent('oversized-test', '🚀'.repeat(2000))
    assert.ok(oversized && existsSync(oversized))
    const oversizedBytes = statSync(oversized).size
    assert.ok(oversizedBytes <= 2048, `Crash log should respect maxFileBytes=2048 (got ${oversizedBytes})`)
    assert.match(readFileSync(oversized, 'utf8'), /truncated to 2048 bytes/)

    // Rotation check: write 6 more events (total 8 written with maxFiles=4)
    const createdPaths: string[] = []
    for (let i = 0; i < 6; i += 1) {
      const p = guard.recordEvent(`rot-${i}`, new Error(`Event ${i}`))
      assert.ok(p)
      createdPaths.push(p!)
    }
    const remainingFiles = readdirSync(logDir).filter((f) => f.endsWith('.log'))
    assert.equal(remainingFiles.length, 4, `Log rotation must retain maxFiles=4 (found ${remainingFiles.length})`)
    assert.ok(!existsSync(writtenPath), 'Oldest rotated crash file should have been pruned')
    assert.ok(existsSync(createdPaths[createdPaths.length - 1]), 'Newest crash file must be retained')

    // WebContents attach + recovery + clean-exit ignore + crash-loop cap
    let recoveredCount = 0
    let reloadCount = 0
    const mockWc = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      reload: () => {
        reloadCount += 1
      },
      getURL: () => 'https://portal.edu/quiz?session=superSecretSessionToken'
    })

    const detachCustom = guard.attachWebContents(
      mockWc as unknown as WebContents,
      'dashboard',
      () => {
        recoveredCount += 1
      }
    )

    // Clean exit should be ignored
    const countBeforeClean = readdirSync(logDir).length
    mockWc.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
    assert.equal(recoveredCount, 0, 'clean-exit must not trigger recovery')
    assert.equal(readdirSync(logDir).length, countBeforeClean)

    // Crash should record redacted log & invoke recovery
    mockWc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 139 })
    assert.equal(recoveredCount, 1, 'crashed renderer must trigger onRecover')

    // Unresponsive should also record & invoke recovery
    mockWc.emit('unresponsive')
    assert.equal(recoveredCount, 2, 'unresponsive renderer must trigger onRecover')
    detachCustom()

    // After detach, further events do nothing
    mockWc.emit('unresponsive')
    assert.equal(recoveredCount, 2, 'detached WebContents must not fire recovery again')

    // Default reload recovery with crash-loop cap (max 3 reloads in window)
    const detachAuto = guard.attachWebContents(mockWc as unknown as WebContents, 'portal-tab')
    for (let i = 0; i < 5; i += 1) {
      mockWc.emit('render-process-gone', {}, { reason: 'oom', exitCode: 137 })
    }
    assert.equal(reloadCount, 3, 'Default auto-reload must cap at 3 per window to avoid crash loops')
    detachAuto()

    // Sanitized problem report verification
    const report = buildSanitizedProblemReport({
      logDir,
      appVersion: '1.2.3-test',
      recentLogs: [
        '{"event":"solver","studentText":"My confidential personal essay about my family","status":"ok"}',
        'GET https://canvas.edu/courses/12?access_token=tok_secret_777 using Bearer jwt_secret_999',
        'Error reading C:\\Users\\AliceSmith\\Desktop\\notes.pdf with key sk-ant-api03-leak123456789'
      ]
    })

    assert.match(report, /AutoFill Desk Sanitized Problem Report/)
    assert.match(report, /App Version: 1\.2\.3-test/)
    assert.match(report, /Recent Crash Reports/)
    assert.ok(!report.includes('superSecretSessionToken'), 'Report must not leak renderer URL query token')
    assert.ok(!report.includes('My confidential personal essay'), 'Report must scrub studentText fields')
    assert.ok(!report.includes('tok_secret_777'), 'Report must strip log URL query tokens')
    assert.ok(!report.includes('jwt_secret_999'), 'Report must redact Bearer tokens')
    assert.ok(!report.includes('AliceSmith'), 'Report must redact Windows usernames')
    assert.ok(!report.includes('sk-ant-api03-leak123456789'), 'Report must redact API keys')
    assert.ok(report.includes('[REDACTED_CONTENT]'), 'Scrubbed student content should show placeholder')
    assert.ok(report.includes('https://canvas.edu/courses/12'), 'Sanitized URL path should remain diagnostic')
  } finally {
    guard.uninstall()
    assert.equal(process.listenerCount('uncaughtException'), beforeUncaught, 'uninstall must restore uncaughtException')
    assert.equal(process.listenerCount('unhandledRejection'), beforeRejection, 'uninstall must restore unhandledRejection')
    rmSync(dir, { recursive: true, force: true })
  }

  assert.equal(fatalSummaries.length, 0)
}

function writeSizedFile(filePath: string, bytes: number, mtimeMs: number): void {
  writeFileSync(filePath, Buffer.alloc(bytes, 0x61))
  const sec = mtimeMs / 1000
  utimesSync(filePath, sec, sec)
}

function testStorageFootprintAndHygiene(): void {
  // Missing dir returns clean empty footprint without throwing
  const missingReport = inspectStorageFootprint(join(tmpdir(), `af-does-not-exist-${Date.now()}`))
  assert.equal(missingReport.totalManagedBytes, 0)
  assert.equal(missingReport.totalManagedFiles, 0)
  assert.equal(missingReport.buckets['flight-logs'].exists, false)

  const root = mkdtempSync(join(tmpdir(), 'af-storage-hygiene-'))
  const externalDir = mkdtempSync(join(tmpdir(), 'af-external-target-'))
  const externalFile = join(externalDir, 'do-not-delete.txt')
  writeFileSync(externalFile, 'sacred external content', 'utf8')

  try {
    const DAY = 86_400_000
    const nowMs = Date.UTC(2026, 11, 14, 12, 0, 0)

    // Create ALL protected user config/state files + Documents/AutoFill Deliverables
    const protectedFiles: Record<string, string> = {
      'config.json': '{"theme":"dark"}',
      'course-map.json': '{"courses":[]}',
      'writing-voice.json': '{"samples":[]}',
      'campus-memory.json': '{"facts":[]}',
      'portal-mission.json': '{"items":[]}',
      'course-context.json': '{"contexts":{}}',
      'hud-state.json': '{"x":100,"y":100}',
      'session.enc': 'encrypted-session-blob'
    }
    for (const [name, body] of Object.entries(protectedFiles)) {
      writeFileSync(join(root, name), body, 'utf8')
      // Backdate them to 365 days ago to prove age limits NEVER touch protected files
      const oldSec = (nowMs - 365 * DAY) / 1000
      utimesSync(join(root, name), oldSec, oldSec)
    }
    const deliverablePath = join(root, 'Documents', 'AutoFill Deliverables', 'Final Essay.docx')
    mkdirSync(join(root, 'Documents', 'AutoFill Deliverables'), { recursive: true })
    writeFileSync(deliverablePath, 'student final deliverable', 'utf8')

    // Managed non-pruned OCR cache
    mkdirSync(join(root, 'ocr-results'), { recursive: true })
    writeSizedFile(join(root, 'ocr-results', 'scan-01.json'), 4096, nowMs - 200 * DAY)

    // flight-logs: 1 aged file (45d, 1000B), 3 fresh files (5d=1000B, 3d=1000B, 1d=1000B)
    const flightDir = join(root, 'flight-logs')
    mkdirSync(flightDir, { recursive: true })
    writeSizedFile(join(flightDir, 'run-aged.jsonl'), 1000, nowMs - 45 * DAY)
    writeSizedFile(join(flightDir, 'run-old-lru.jsonl'), 1000, nowMs - 5 * DAY)
    writeSizedFile(join(flightDir, 'run-mid.jsonl'), 1000, nowMs - 3 * DAY)
    writeSizedFile(join(flightDir, 'run-new.jsonl'), 1000, nowMs - 1 * DAY)
    // Add symlink inside flight-logs pointing outside userDataDir — must be skipped!
    symlinkSync(externalFile, join(flightDir, 'link-outside.jsonl'))

    // course-snapshots: 3 nested course folders (150d aged, 20d LRU, 2d fresh)
    const snapDir = join(root, 'course-snapshots')
    for (const [course, ageDays, bytes] of [
      ['hist-101-old', 150, 2000],
      ['econ-201-lru', 20, 2000],
      ['cs-301-fresh', 2, 2000]
    ] as const) {
      const itemsDir = join(snapDir, course, 'items')
      mkdirSync(itemsDir, { recursive: true })
      writeSizedFile(join(snapDir, course, 'tree.json'), 500, nowMs - ageDays * DAY)
      writeSizedFile(join(itemsDir, 'doc.json'), bytes - 500, nowMs - ageDays * DAY)
    }

    // crash-logs: 2 files (40d aged=600B, 1d fresh=600B)
    const crashDir = join(root, 'crash-logs')
    mkdirSync(crashDir, { recursive: true })
    writeSizedFile(join(crashDir, 'crash-old.log'), 600, nowMs - 40 * DAY)
    writeSizedFile(join(crashDir, 'crash-new.log'), 600, nowMs - 1 * DAY)

    // 1. Inspect footprint
    const footprint = inspectStorageFootprint(root)
    assert.equal(footprint.buckets['flight-logs'].bytes, 4000)
    assert.equal(footprint.buckets['flight-logs'].fileCount, 4, 'Symlinks must not be counted as regular files')
    assert.equal(footprint.buckets['course-snapshots'].bytes, 6000)
    assert.equal(footprint.buckets['course-snapshots'].fileCount, 6)
    assert.equal(footprint.buckets['course-snapshots'].entryCount, 3)
    assert.equal(footprint.buckets['crash-logs'].bytes, 1200)
    assert.equal(footprint.buckets['crash-logs'].fileCount, 2)
    assert.equal(footprint.buckets['ocr-results'].bytes, 4096)
    assert.equal(footprint.totalManagedBytes, 4000 + 6000 + 1200 + 4096)
    assert.equal(footprint.totalManagedFiles, 4 + 6 + 2 + 1)

    const limits = {
      flightLogsMaxAgeDays: 30,
      flightLogsMaxBytes: 2200, // after removing 1000B aged -> 3000B left -> evict oldest 1000B -> 2000B left
      snapshotsMaxAgeDays: 120,
      snapshotsMaxBytes: 2500, // after removing 2000B aged -> 4000B left -> evict econ-201-lru (2000B) -> 2000B left
      crashLogsMaxAgeDays: 30,
      crashLogsMaxBytes: 10_000
    }

    // 2. Dry run must predict exact reclaimable bytes without deleting anything
    const dry = pruneManagedStorage({ userDataDir: root, limits, dryRun: true, nowMs })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.errors.length, 0)
    assert.equal(dry.buckets['flight-logs'].reclaimedBytes, 2000)
    assert.equal(dry.buckets['course-snapshots'].reclaimedBytes, 4000)
    assert.equal(dry.buckets['crash-logs'].reclaimedBytes, 600)
    assert.equal(dry.totalReclaimedBytes, 6600)

    // Confirm NOTHING was deleted during dryRun
    assert.ok(existsSync(join(flightDir, 'run-aged.jsonl')), 'dryRun must not delete aged flight log')
    assert.ok(existsSync(join(flightDir, 'run-old-lru.jsonl')), 'dryRun must not delete LRU flight log')
    assert.ok(existsSync(join(snapDir, 'hist-101-old')), 'dryRun must not delete aged snapshot')
    assert.ok(existsSync(join(snapDir, 'econ-201-lru')), 'dryRun must not delete LRU snapshot')
    assert.ok(existsSync(join(crashDir, 'crash-old.log')), 'dryRun must not delete aged crash log')

    // 3. Live prune must evict exact aged + oldest-LRU entries
    const live = pruneManagedStorage({ userDataDir: root, limits, dryRun: false, nowMs })
    assert.equal(live.dryRun, false)
    assert.equal(live.errors.length, 0)
    assert.equal(live.totalReclaimedBytes, 6600)
    assert.deepEqual(live.buckets['flight-logs'].entries.map((e) => e.reason), ['age', 'size'])
    assert.deepEqual(live.buckets['course-snapshots'].entries.map((e) => e.reason), ['age', 'size'])
    assert.deepEqual(live.buckets['crash-logs'].entries.map((e) => e.reason), ['age'])

    // Verify evicted vs preserved entries
    assert.ok(!existsSync(join(flightDir, 'run-aged.jsonl')), 'aged flight log must be deleted')
    assert.ok(!existsSync(join(flightDir, 'run-old-lru.jsonl')), 'oldest LRU flight log must be deleted')
    assert.ok(existsSync(join(flightDir, 'run-mid.jsonl')), 'mid flight log must be preserved')
    assert.ok(existsSync(join(flightDir, 'run-new.jsonl')), 'newest flight log must be preserved')

    assert.ok(!existsSync(join(snapDir, 'hist-101-old')), 'aged course snapshot must be deleted')
    assert.ok(!existsSync(join(snapDir, 'econ-201-lru')), 'oldest LRU course snapshot must be deleted')
    assert.ok(existsSync(join(snapDir, 'cs-301-fresh', 'items', 'doc.json')), 'newest course snapshot must remain intact')

    assert.ok(!existsSync(join(crashDir, 'crash-old.log')), 'aged crash log must be deleted')
    assert.ok(existsSync(join(crashDir, 'crash-new.log')), 'fresh crash log must be preserved')

    // Verify ALL protected userData files, Documents, ocr-results, and external symlink target are untouched
    for (const [name, body] of Object.entries(protectedFiles)) {
      const p = join(root, name)
      assert.ok(existsSync(p), `Protected file ${name} must NEVER be deleted`)
      assert.equal(readFileSync(p, 'utf8'), body, `Protected file ${name} must remain unmodified`)
    }
    assert.equal(
      readFileSync(deliverablePath, 'utf8'),
      'student final deliverable',
      'User Documents/AutoFill Deliverables must NEVER be touched'
    )
    assert.ok(existsSync(join(root, 'ocr-results', 'scan-01.json')), 'ocr-results must not be pruned')
    assert.equal(
      readFileSync(externalFile, 'utf8'),
      'sacred external content',
      'External symlink target must NEVER be deleted'
    )

    // Verify PROTECTED_USER_DATA_ENTRIES lists every critical file
    for (const req of [
      'config.json',
      'course-map.json',
      'writing-voice.json',
      'campus-memory.json',
      'portal-mission.json',
      'course-context.json'
    ]) {
      assert.ok(
        (PROTECTED_USER_DATA_ENTRIES as readonly string[]).includes(req),
        `PROTECTED_USER_DATA_ENTRIES should include ${req}`
      )
    }

    // Re-inspect footprint after pruning
    const after = inspectStorageFootprint(root)
    assert.equal(after.buckets['flight-logs'].bytes, 2000)
    assert.equal(after.buckets['course-snapshots'].bytes, 2000)
    assert.equal(after.buckets['crash-logs'].bytes, 600)
    assert.equal(after.buckets['ocr-results'].bytes, 4096)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(externalDir, { recursive: true, force: true })
  }
}

function runAll(): void {
  testAppIcons()
  testCrashRedaction()
  testCrashGuardLoggingRotationAndRecovery()
  testStorageFootprintAndHygiene()
}

export const suite = {
  name: 'stability-and-hygiene',
  run: async (): Promise<void> => {
    runAll()
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  runAll()
  console.log('[stability-and-hygiene] ALL TESTS PASSED (icons, crash-guard, redaction, rotation, storage-hygiene)')
}
