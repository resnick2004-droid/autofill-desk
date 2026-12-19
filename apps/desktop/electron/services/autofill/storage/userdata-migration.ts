/**
 * One-time, non-destructive userData migration when upgrading from legacy `HUD Copilot` /
 * `@copilot/desktop` builds to the branded `AutoFill Desk` packaged app.
 *
 * Copies only student settings & local caches when the target userData directory has no
 * `config.json` yet, leaving the legacy folder completely untouched and writing a marker file
 * so migration runs at most once.
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const LEGACY_APP_DIRS = ['HUD Copilot', '@copilot/desktop'] as const

const MIGRATABLE_FILES = [
  'config.json',
  'course-map.json',
  'course-context.json',
  'writing-voice.json',
  'campus-memory.json',
  'instructor-contacts.json',
  'email-sweep-cache.json',
  'portal-mission.json'
] as const

export interface UserDataMigrationResult {
  migrated: boolean
  fromDir?: string
  copiedFiles: string[]
}

/**
 * Migrates core local state files from a legacy sibling Application Support / AppData folder
 * into `targetUserDataDir` if `targetUserDataDir/config.json` does not exist yet.
 */
export function migrateLegacyUserDataIfNeeded(targetUserDataDir: string): UserDataMigrationResult {
  if (!targetUserDataDir) return { migrated: false, copiedFiles: [] }
  const markerPath = join(targetUserDataDir, '.migrated-from')
  const targetConfig = join(targetUserDataDir, 'config.json')
  if (existsSync(targetConfig) || existsSync(markerPath)) {
    return { migrated: false, copiedFiles: [] }
  }

  const parentDir = dirname(targetUserDataDir)
  const currentName = basename(targetUserDataDir)
  for (const legacyName of LEGACY_APP_DIRS) {
    if (legacyName === currentName) continue
    const legacyDir = join(parentDir, legacyName)
    if (!existsSync(join(legacyDir, 'config.json'))) continue

    mkdirSync(targetUserDataDir, { recursive: true })
    const copiedFiles: string[] = []
    for (const file of MIGRATABLE_FILES) {
      const src = join(legacyDir, file)
      const dst = join(targetUserDataDir, file)
      if (!existsSync(src) || existsSync(dst)) continue
      try {
        copyFileSync(src, dst)
        copiedFiles.push(file)
      } catch {
        // Non-fatal: continue copying remaining files
      }
    }
    try {
      writeFileSync(markerPath, JSON.stringify({ from: legacyName, migratedAt: Date.now(), copiedFiles }, null, 2), 'utf8')
    } catch {
      /* ignore */
    }
    return { migrated: copiedFiles.length > 0, fromDir: legacyDir, copiedFiles }
  }

  return { migrated: false, copiedFiles: [] }
}

