/**
 * Measures the whole-document reader (portal/documents/document-reader.ts) on local files, offline.
 *
 *   npm run read:doc -- <file> [<file>…] [--out <dir>]
 *
 * Prints ONE JSON line per file and nothing else:
 *   {"file":"<base name>","kind":"pdf","quality":"text","pages":42,"imagePages":0,"chars":118230,"ms":812}
 * Never prints document text or a full path (files may be private course material). With `--out`,
 * also writes `<dir>/<base name>.txt` holding the text. Runs in the app's own Node runtime
 * (Electron as Node), no network, no model.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { readDocument } from '../electron/services/autofill/portal/documents/document-reader'

/** Larger files are not read (a bound for this tool, far above any course document). */
const MAX_FILE_BYTES = 1024 * 1024 * 1024

function emit(line: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(line) + '\n')
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const files: string[] = []
  let outDir: string | null = null
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') {
      outDir = args[++i] || null
      if (!outDir) {
        process.stderr.write('read:doc: --out needs a folder\n')
        return 2
      }
    } else if (args[i] === '-h' || args[i] === '--help') {
      process.stderr.write('usage: npm run read:doc -- <file> [<file>…] [--out <dir>]\n')
      return 0
    } else {
      files.push(args[i])
    }
  }
  if (files.length === 0) {
    process.stderr.write('usage: npm run read:doc -- <file> [<file>…] [--out <dir>]\n')
    return 2
  }
  // npm runs scripts from the package folder; relative paths are the caller's.
  const base = process.env.INIT_CWD || process.cwd()
  const out = outDir ? resolve(base, outDir) : null
  if (out) mkdirSync(out, { recursive: true })

  // Nothing but the JSON lines reaches the terminal: libraries' own console output is dropped.
  const noop = (): void => {}
  console.log = noop
  console.info = noop
  console.warn = noop
  console.error = noop
  console.debug = noop

  let failures = 0
  for (const f of files) {
    const path = resolve(base, f)
    const name = basename(path)
    let bytes: Buffer
    try {
      const st = statSync(path)
      if (!st.isFile()) throw new Error('not a file')
      if (st.size > MAX_FILE_BYTES) {
        emit({ file: name, error: 'larger than 1 GB, not read' })
        failures++
        continue
      }
      bytes = readFileSync(path)
    } catch {
      emit({ file: name, error: 'cannot read file' })
      failures++
      continue
    }
    const t0 = Date.now()
    const doc = await readDocument(bytes, name)
    const ms = Date.now() - t0
    emit({
      file: name,
      kind: doc.kind,
      quality: doc.quality,
      pages: doc.pages ?? null,
      imagePages: doc.imagePages ?? null,
      chars: doc.text.length,
      ms
    })
    if (out) {
      try {
        writeFileSync(join(out, `${name}.txt`), doc.text)
      } catch {
        emit({ file: name, error: 'cannot write text file' })
        failures++
      }
    }
  }
  return failures ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  () => {
    process.stderr.write('read:doc: failed\n')
    process.exit(1)
  }
)
