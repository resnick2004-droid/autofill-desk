/**
 * Semester Storage Hygiene Service (`services/autofill/storage/storage-hygiene.ts`).
 *
 * Inspects and prunes AutoFill Desk's managed cache/log subdirectories under `userData`:
 * - `inspectStorageFootprint(userDataDir)` reports byte sizes, file counts, and timestamps across
 *   all managed subfolders (`flight-logs`, `course-snapshots`, `crash-logs`, `ocr-results`).
 * - `pruneManagedStorage(opts)` evicts oldest entries first (age limit, then LRU by mtime under
 *   byte cap) strictly inside the prunable allowlist (`flight-logs`, `course-snapshots`,
 *   `crash-logs`). Supports `dryRun: true` for previewing reclaimable bytes.
 *
 * Safety invariants:
 * - Never touches root `userData` state files (`config.json`, `course-map.json`,
 *   `writing-voice.json`, `campus-memory.json`, `portal-mission.json`, `course-context.json`,
 *   `hud-state.json`, `session.enc`) or user deliverables (`Documents/AutoFill Deliverables`).
 * - Never follows or deletes symbolic links.
 * - Imports nothing from `electron`, so tests and tooling run directly under plain Node.
 */
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

export const MANAGED_STORAGE_BUCKETS = [
  'flight-logs',
  'course-snapshots',
  'crash-logs',
  'ocr-results'
] as const

export type ManagedStorageBucket = (typeof MANAGED_STORAGE_BUCKETS)[number]

export const PRUNABLE_STORAGE_BUCKETS = [
  'flight-logs',
  'course-snapshots',
  'crash-logs'
] as const

export type PrunableStorageBucket = (typeof PRUNABLE_STORAGE_BUCKETS)[number]

/** Files and directories under `userData` / user profile that hygiene must NEVER modify or delete. */
export const PROTECTED_USER_DATA_ENTRIES = [
  'config.json',
  'course-map.json',
  'writing-voice.json',
  'campus-memory.json',
  'portal-mission.json',
  'course-context.json',
  'course-model',
  'course-model-legacy',
  'hud-state.json',
  'session.enc',
  'Documents'
] as const

const MS_PER_DAY = 86_400_000
const MB = 1024 * 1024

export const DEFAULT_STORAGE_LIMITS: Required<StoragePruneLimits> = {
  flightLogsMaxBytes: 50 * MB,
  flightLogsMaxAgeDays: 30,
  snapshotsMaxBytes: 250 * MB,
  snapshotsMaxAgeDays: 120,
  crashLogsMaxBytes: 10 * MB,
  crashLogsMaxAgeDays: 30
}

export interface StorageBucketFootprint {
  name: ManagedStorageBucket
  path: string
  exists: boolean
  bytes: number
  fileCount: number
  entryCount: number
  oldestMtimeMs: number | null
  newestMtimeMs: number | null
}

export interface StorageFootprintReport {
  userDataDir: string
  totalManagedBytes: number
  totalManagedFiles: number
  buckets: Record<ManagedStorageBucket, StorageBucketFootprint>
}

export interface StoragePruneLimits {
  flightLogsMaxBytes?: number
  flightLogsMaxAgeDays?: number
  snapshotsMaxBytes?: number
  snapshotsMaxAgeDays?: number
  crashLogsMaxBytes?: number
  crashLogsMaxAgeDays?: number
}

export interface StoragePruneOptions {
  userDataDir: string
  limits?: StoragePruneLimits
  dryRun?: boolean
  nowMs?: number
}

export type PruneReason = 'age' | 'size'

export interface PrunedEntryRecord {
  bucket: PrunableStorageBucket
  path: string
  relativePath: string
  bytes: number
  fileCount: number
  mtimeMs: number
  reason: PruneReason
}

export interface BucketPruneSummary {
  bucket: PrunableStorageBucket
  scannedBytes: number
  scannedFiles: number
  reclaimedBytes: number
  reclaimedFiles: number
  remainingBytes: number
  remainingFiles: number
  entries: PrunedEntryRecord[]
}

export interface StoragePruneResult {
  userDataDir: string
  dryRun: boolean
  nowMs: number
  totalReclaimedBytes: number
  totalReclaimedFiles: number
  reclaimedEntries: PrunedEntryRecord[]
  buckets: Record<PrunableStorageBucket, BucketPruneSummary>
  errors: string[]
}

interface ScannedEntry {
  name: string
  path: string
  isDirectory: boolean
  bytes: number
  fileCount: number
  mtimeMs: number
}

function isContainedWithin(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = resolve(parentDir)
  const resolvedCandidate = resolve(candidatePath)
  const prefix = resolvedParent.endsWith(sep) ? resolvedParent : `${resolvedParent}${sep}`
  return resolvedCandidate.startsWith(prefix)
}

function measureDirectoryTree(dirPath: string): {
  bytes: number
  fileCount: number
  newestMtimeMs: number | null
} {
  let bytes = 0
  let fileCount = 0
  let newestMtimeMs: number | null = null

  const stack: string[] = [dirPath]
  while (stack.length > 0) {
    const current = stack.pop()!
    let names: string[]
    try {
      names = readdirSync(current)
    } catch {
      continue
    }
    for (const name of names) {
      const childPath = join(current, name)
      if (!isContainedWithin(dirPath, childPath)) continue
      try {
        const st = lstatSync(childPath)
        if (st.isSymbolicLink()) continue
        if (st.isFile()) {
          bytes += st.size
          fileCount += 1
          if (newestMtimeMs === null || st.mtimeMs > newestMtimeMs) {
            newestMtimeMs = st.mtimeMs
          }
        } else if (st.isDirectory()) {
          stack.push(childPath)
        }
      } catch {
        // Ignore transient or unreadable entries
      }
    }
  }

  return { bytes, fileCount, newestMtimeMs }
}

function scanManagedBucket(bucketDir: string): {
  exists: boolean
  entries: ScannedEntry[]
  bytes: number
  fileCount: number
  oldestMtimeMs: number | null
  newestMtimeMs: number | null
} {
  if (!existsSync(bucketDir)) {
    return {
      exists: false,
      entries: [],
      bytes: 0,
      fileCount: 0,
      oldestMtimeMs: null,
      newestMtimeMs: null
    }
  }

  try {
    const rootStat = lstatSync(bucketDir)
    // Refuse to inspect or traverse symlinks masquerading as managed folders
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return {
        exists: false,
        entries: [],
        bytes: 0,
        fileCount: 0,
        oldestMtimeMs: null,
        newestMtimeMs: null
      }
    }
  } catch {
    return {
      exists: false,
      entries: [],
      bytes: 0,
      fileCount: 0,
      oldestMtimeMs: null,
      newestMtimeMs: null
    }
  }

  let names: string[]
  try {
    names = readdirSync(bucketDir)
  } catch {
    return {
      exists: true,
      entries: [],
      bytes: 0,
      fileCount: 0,
      oldestMtimeMs: null,
      newestMtimeMs: null
    }
  }

  const entries: ScannedEntry[] = []
  let totalBytes = 0
  let totalFiles = 0
  let oldestMtimeMs: number | null = null
  let newestMtimeMs: number | null = null

  for (const name of names) {
    const entryPath = join(bucketDir, name)
    if (!isContainedWithin(bucketDir, entryPath)) continue
    try {
      const st = lstatSync(entryPath)
      if (st.isSymbolicLink()) continue

      let entry: ScannedEntry
      if (st.isFile()) {
        entry = {
          name,
          path: entryPath,
          isDirectory: false,
          bytes: st.size,
          fileCount: 1,
          mtimeMs: st.mtimeMs
        }
      } else if (st.isDirectory()) {
        const tree = measureDirectoryTree(entryPath)
        entry = {
          name,
          path: entryPath,
          isDirectory: true,
          bytes: tree.bytes,
          fileCount: tree.fileCount,
          mtimeMs: tree.newestMtimeMs ?? st.mtimeMs
        }
      } else {
        continue
      }

      entries.push(entry)
      totalBytes += entry.bytes
      totalFiles += entry.fileCount
      if (oldestMtimeMs === null || entry.mtimeMs < oldestMtimeMs) oldestMtimeMs = entry.mtimeMs
      if (newestMtimeMs === null || entry.mtimeMs > newestMtimeMs) newestMtimeMs = entry.mtimeMs
    } catch {
      // Skip unreadable or concurrently deleted entries
    }
  }

  return {
    exists: true,
    entries,
    bytes: totalBytes,
    fileCount: totalFiles,
    oldestMtimeMs,
    newestMtimeMs
  }
}

/**
 * Inspects byte sizes, file counts, and mtime bounds across AutoFill Desk's managed subfolders
 * inside `userDataDir` (`flight-logs`, `course-snapshots`, `crash-logs`, `ocr-results`).
 * Read-only; never touches user configuration files or `Documents/AutoFill Deliverables`.
 */
export function inspectStorageFootprint(userDataDir: string): StorageFootprintReport {
  const resolvedRoot = resolve(userDataDir)
  const buckets = {} as Record<ManagedStorageBucket, StorageBucketFootprint>
  let totalManagedBytes = 0
  let totalManagedFiles = 0

  for (const name of MANAGED_STORAGE_BUCKETS) {
    const bucketPath = join(resolvedRoot, name)
    const scanned = scanManagedBucket(bucketPath)
    buckets[name] = {
      name,
      path: bucketPath,
      exists: scanned.exists,
      bytes: scanned.bytes,
      fileCount: scanned.fileCount,
      entryCount: scanned.entries.length,
      oldestMtimeMs: scanned.oldestMtimeMs,
      newestMtimeMs: scanned.newestMtimeMs
    }
    totalManagedBytes += scanned.bytes
    totalManagedFiles += scanned.fileCount
  }

  return {
    userDataDir: resolvedRoot,
    totalManagedBytes,
    totalManagedFiles,
    buckets
  }
}

function resolveBucketPolicy(
  bucket: PrunableStorageBucket,
  limits?: StoragePruneLimits
): { maxBytes: number; maxAgeDays: number } {
  switch (bucket) {
    case 'flight-logs':
      return {
        maxBytes: limits?.flightLogsMaxBytes ?? DEFAULT_STORAGE_LIMITS.flightLogsMaxBytes,
        maxAgeDays: limits?.flightLogsMaxAgeDays ?? DEFAULT_STORAGE_LIMITS.flightLogsMaxAgeDays
      }
    case 'course-snapshots':
      return {
        maxBytes: limits?.snapshotsMaxBytes ?? DEFAULT_STORAGE_LIMITS.snapshotsMaxBytes,
        maxAgeDays: limits?.snapshotsMaxAgeDays ?? DEFAULT_STORAGE_LIMITS.snapshotsMaxAgeDays
      }
    case 'crash-logs':
      return {
        maxBytes: limits?.crashLogsMaxBytes ?? DEFAULT_STORAGE_LIMITS.crashLogsMaxBytes,
        maxAgeDays: limits?.crashLogsMaxAgeDays ?? DEFAULT_STORAGE_LIMITS.crashLogsMaxAgeDays
      }
  }
}

/**
 * Evicts oldest entries first (LRU by mtime) strictly inside the prunable managed subdirectories
 * (`flight-logs`, `course-snapshots`, `crash-logs`) whenever an entry exceeds its age limit or the
 * directory exceeds its byte cap.
 *
 * Pass `dryRun: true` to compute reclaimable bytes and entries without deleting anything.
 */
export function pruneManagedStorage(opts: StoragePruneOptions): StoragePruneResult {
  const resolvedRoot = resolve(opts.userDataDir)
  const dryRun = Boolean(opts.dryRun)
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()

  const buckets = {} as Record<PrunableStorageBucket, BucketPruneSummary>
  const reclaimedEntries: PrunedEntryRecord[] = []
  const errors: string[] = []
  let totalReclaimedBytes = 0
  let totalReclaimedFiles = 0

  for (const bucket of PRUNABLE_STORAGE_BUCKETS) {
    const bucketDir = join(resolvedRoot, bucket)
    const scanned = scanManagedBucket(bucketDir)
    const { maxBytes, maxAgeDays } = resolveBucketPolicy(bucket, opts.limits)

    // Sort oldest-first by mtime, tie-breaking deterministically by entry name
    const sorted = [...scanned.entries].sort(
      (a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name)
    )

    const planned: Array<{ entry: ScannedEntry; reason: PruneReason }> = []
    const kept: ScannedEntry[] = []

    const hasAgeCap = Number.isFinite(maxAgeDays) && maxAgeDays >= 0
    const ageCutoffMs = hasAgeCap ? nowMs - maxAgeDays * MS_PER_DAY : -Infinity

    // Phase 1: Age-based eviction
    for (const entry of sorted) {
      if (hasAgeCap && entry.mtimeMs < ageCutoffMs) {
        planned.push({ entry, reason: 'age' })
      } else {
        kept.push(entry)
      }
    }

    // Phase 2: Byte-cap LRU eviction (oldest remaining entries evicted first)
    const hasByteCap = Number.isFinite(maxBytes) && maxBytes >= 0
    let remainingBytes = kept.reduce((sum, e) => sum + e.bytes, 0)
    let keptIdx = 0
    while (hasByteCap && remainingBytes > maxBytes && keptIdx < kept.length) {
      const oldest = kept[keptIdx]
      keptIdx += 1
      planned.push({ entry: oldest, reason: 'size' })
      remainingBytes -= oldest.bytes
    }

    const bucketPruned: PrunedEntryRecord[] = []
    let bucketReclaimedBytes = 0
    let bucketReclaimedFiles = 0

    for (const { entry, reason } of planned) {
      // Defense-in-depth containment check before touching disk
      if (!isContainedWithin(resolvedRoot, bucketDir) || !isContainedWithin(bucketDir, entry.path)) {
        errors.push(`Refused unsafe path outside managed bucket: ${entry.name}`)
        continue
      }

      if (!dryRun) {
        try {
          const st = lstatSync(entry.path)
          if (st.isSymbolicLink()) continue
          rmSync(entry.path, { recursive: entry.isDirectory, force: true })
        } catch (err) {
          errors.push(
            `Failed to prune ${bucket}/${entry.name}: ${err instanceof Error ? err.message : String(err)}`
          )
          continue
        }
      }

      const record: PrunedEntryRecord = {
        bucket,
        path: entry.path,
        relativePath: relative(resolvedRoot, entry.path),
        bytes: entry.bytes,
        fileCount: entry.fileCount,
        mtimeMs: entry.mtimeMs,
        reason
      }
      bucketPruned.push(record)
      reclaimedEntries.push(record)
      bucketReclaimedBytes += entry.bytes
      bucketReclaimedFiles += entry.fileCount
    }

    totalReclaimedBytes += bucketReclaimedBytes
    totalReclaimedFiles += bucketReclaimedFiles

    buckets[bucket] = {
      bucket,
      scannedBytes: scanned.bytes,
      scannedFiles: scanned.fileCount,
      reclaimedBytes: bucketReclaimedBytes,
      reclaimedFiles: bucketReclaimedFiles,
      remainingBytes: Math.max(0, scanned.bytes - bucketReclaimedBytes),
      remainingFiles: Math.max(0, scanned.fileCount - bucketReclaimedFiles),
      entries: bucketPruned
    }
  }

  return {
    userDataDir: resolvedRoot,
    dryRun,
    nowMs,
    totalReclaimedBytes,
    totalReclaimedFiles,
    reclaimedEntries,
    buckets,
    errors
  }
}
