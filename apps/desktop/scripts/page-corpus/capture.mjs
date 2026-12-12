#!/usr/bin/env node
// Capture real portal pages into the PRIVATE local corpus (never committed — pages hold the
// student's personal data). Read-only: each page opens in a background Chrome tab, is serialized, and
// the tab is closed. Nothing is clicked or typed.
//
//   node apps/desktop/scripts/page-corpus/capture.mjs --items pm_12_1,pm_12_2   # URLs from the saved checklist
//   node apps/desktop/scripts/page-corpus/capture.mjs --url https://…  --name my-page
//   options: --settle <seconds> (default 8) · --front (keep the new tab visible while it settles:
//            some pages render their content only in a visible tab; the previous tab is restored)
//
// Output: ~/Library/Application Support/@copilot/desktop/page-corpus/<name>.json
// URLs are never printed with their query string (it can carry session ids).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const appData = join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop')
const corpusDir = join(appData, 'page-corpus')

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const settle = Number(opt('settle') || 8)

const redact = (u) => {
  try {
    const p = new URL(u)
    return `${p.origin}${p.pathname}${p.search ? '?…' : ''}`
  } catch {
    return '(invalid url)'
  }
}
const slug = (s) =>
  String(s || 'page')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'page'

const targets = []
if (opt('url')) targets.push({ url: opt('url'), name: slug(opt('name') || new URL(opt('url')).pathname) })
if (opt('items')) {
  const mission = JSON.parse(readFileSync(join(appData, 'portal-mission.json'), 'utf8'))
  const items = mission.items || mission.mission?.items || []
  for (const id of opt('items').split(',')) {
    const it = items.find((x) => x.id === id)
    if (!it?.url) {
      console.error(`skip ${id}: no such checklist item or no URL`)
      continue
    }
    targets.push({ url: it.url, name: `${slug(it.course || '')}-${id}-${slug(it.title)}`.replace(/^-/, ''), itemId: id, title: it.title })
  }
}
if (!targets.length) {
  console.error('nothing to capture: pass --items <ids> or --url <url>')
  process.exit(1)
}
for (const t of targets) if (!/^https:\/\//i.test(t.url)) throw new Error(`refusing non-https URL ${redact(t.url)}`)

mkdirSync(corpusDir, { recursive: true, mode: 0o700 })
const work = join(tmpdir(), `page-corpus-${process.pid}`)
mkdirSync(work, { recursive: true })
try {
  execFileSync(
    'osascript',
    [join(here, 'capture-pages.applescript'), join(here, 'capture-page.js'), work, String(settle), args.includes('--front') ? 'front' : 'back', ...targets.map((t) => t.url)],
    { maxBuffer: 1 << 20, timeout: (settle + 30) * 1000 * targets.length }
  )
  targets.forEach((t, i) => {
    const raw = join(work, `${i + 1}.json`)
    if (!existsSync(raw)) return console.error(`✗ ${t.name}: no capture written`)
    const page = JSON.parse(readFileSync(raw, 'utf8'))
    page.capture = { itemId: t.itemId, title: t.title, requestedUrl: t.url, settleSeconds: settle }
    const out = join(corpusDir, `${t.name}.json`)
    writeFileSync(out, JSON.stringify(page), { mode: 0o600 })
    const frames = page.frames || []
    console.log(
      `✓ ${t.name}  ${redact(page.url)}  html=${page.html.length}  shadowRoots=${page.shadowRootCount}  ` +
        `controls=${page.controls.length}  frames=${frames.length} (${frames.filter((f) => f.html).length} captured)`
    )
  })
} finally {
  rmSync(work, { recursive: true, force: true })
}
console.log(`saved to ${corpusDir}`)
