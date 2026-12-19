/**
 * One small JSON file read and written safely: a read that never throws (a missing or damaged
 * file is null) and a write through a temp file in the same folder, renamed into place, so a
 * crash mid-write leaves the old file whole. No `electron` import.
 */
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { dirname } from 'path'

export function readJsonFile(file: string): unknown {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** Never throws; false when the file could not be written. The folder is made when missing. */
export function writeJsonAtomic(file: string, data: unknown, o: { pretty?: boolean; dir?: string; mode?: number } = {}): boolean {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(o.dir ?? dirname(file), { recursive: true })
    writeFileSync(tmp, o.pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data), { encoding: 'utf8', ...(o.mode ? { mode: o.mode } : {}) })
    renameSync(tmp, file)
    return true
  } catch {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* nothing more to do */
    }
    return false
  }
}
