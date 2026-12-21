/**
 * Offline replay of zero-setup voice learning (portal/writing/voice-learning.ts) on the PRIVATE real-page
 * corpus. Pages load with scripts stripped and every network request blocked (same approach as
 * replay.ts). Prints counts, titles and <= 60-char snippets only — never a full post.
 *
 *   npx esbuild apps/desktop/scripts/page-corpus/voice-replay.ts --bundle --platform=node \
 *     --external:electron --outfile=apps/desktop/out/voice-replay.cjs && \
 *   env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron apps/desktop/out/voice-replay.cjs [start-file-filter]
 *
 * 1. Scans every corpus page: identity found?, own posts (with/without text), classmates' bylines.
 * 2. Runs the full crawl starting from the task page (default: the newest discussion-topic capture),
 *    serving each requested address from the corpus (an address not in the corpus "fails to load").
 */
import { app, BrowserWindow, session } from 'electron'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildVoiceLearningPageScript,
  learnVoiceFromPortal,
  snippet,
  type VoicePageScan
} from '../../electron/services/autofill/portal/writing/voice-learning'

const corpusDir = join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop', 'page-corpus')

interface CorpusPage {
  url: string
  title: string
  html: string
}

function inertHtml(html: string, pageUrl: string): string {
  const base = /^https?:\/\//i.test(pageUrl) ? `<base href="${pageUrl.replace(/"/g, '&quot;')}">` : ''
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<head(\s[^>]*)?>/i, (m) => `${m}<meta charset="utf-8">${base}`)
}

const redact = (u: string): string => {
  try {
    const p = new URL(u)
    return `${p.host}${p.pathname}${p.search ? '?…' : ''}`
  } catch {
    return u
  }
}

async function main(): Promise<void> {
  const startFilter = process.argv.slice(2).find((a) => !a.startsWith('-')) || '13_2'
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('file:') }))
  const tmp = mkdtempSync(join(tmpdir(), 'voice-replay-'))
  const files = readdirSync(corpusDir).filter((f) => f.endsWith('.json'))
  const pages = new Map<string, { file: string; page: CorpusPage }>()
  for (const f of files) {
    const page = JSON.parse(readFileSync(join(corpusDir, f), 'utf8')) as CorpusPage
    pages.set(page.url.split('#')[0], { file: f, page })
  }
  const win = new BrowserWindow({ show: false, width: 1280, height: 900 })
  let n = 0
  const load = async (page: CorpusPage): Promise<void> => {
    const file = join(tmp, `page-${n++}.html`)
    writeFileSync(file, inertHtml(page.html, page.url))
    await win.loadFile(file).catch(() => undefined)
  }
  const run = async (script: string): Promise<string | null> => {
    try {
      return String(await win.webContents.executeJavaScript(script))
    } catch (e) {
      console.log(`  script error: ${e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120)}`)
      return null
    }
  }
  try {
    console.log('■ Per-page scan')
    let ownTotal = 0
    for (const { file, page } of [...pages.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      await load(page)
      const raw = await run(buildVoiceLearningPageScript())
      if (!raw) continue
      const scan = JSON.parse(raw) as VoicePageScan
      const withText = scan.posts.filter((p) => p.words >= 25)
      ownTotal += withText.length
      console.log(
        `  ${file}: identity=${scan.identity ? `yes (${scan.identity.source}, ${scan.identity.name.split(' ').length} words)` : 'no'}  own posts=${scan.posts.length} (with text ${withText.length})  classmates' bylines=${scan.otherBylines}  links=${scan.links.length}`
      )
      for (const p of scan.posts) {
        console.log(
          `     - "${snippet(p.title, 50)}" ${p.dateText ? `(${p.dateText}) ` : ''}${p.isReply ? 'reply ' : ''}${p.words}w${p.words ? ` «${snippet(p.body, 60)}»` : ''}${p.threadHref ? ` → ${redact(p.threadHref)}` : ''}`
        )
      }
    }
    console.log(`  own posts with text across the corpus: ${ownTotal}`)

    const start = [...pages.values()].find((p) => p.file.includes(startFilter))
    if (!start) {
      console.log(`no start page matching "${startFilter}"`)
      return
    }
    console.log(`\n■ Crawl from ${start.file} (${redact(start.page.url)})`)
    const requested: string[] = []
    const serve = async (url: string): Promise<string | null> => {
      requested.push(url)
      const hit = pages.get(url.split('#')[0])
      if (!hit) return null
      await load(hit.page)
      return url
    }
    const res = await learnVoiceFromPortal({
      currentUrl: start.page.url,
      courseName: 'replay',
      ops: {
        scanCurrentPage: async (script) => {
          await load(start.page)
          return run(script)
        },
        openTemp: serve,
        navigateTemp: (_t, url) => serve(url),
        scanTemp: (_t, script) => run(script),
        closeTemp: async () => undefined
      },
      onLog: (lvl, msg) => console.log(`  [${lvl}] ${msg}`)
    })
    console.log(`  requested ${requested.length} page(s):`)
    for (const u of requested) console.log(`    ${pages.has(u.split('#')[0]) ? 'served ' : 'MISSING'} ${redact(u)}`)
    console.log(
      `  → status=${res.status} posts=${res.posts.length} topicsVisited=${res.topicsVisited} pagesRead=${res.pagesRead} classmatePostsSeen=${res.classmatePostsSeen} — ${res.reason}`
    )
    for (const p of res.posts) {
      console.log(`    • "${snippet(p.title, 50)}" ${p.dateText} ${p.words}w «${snippet(p.text, 60)}»`)
    }
  } finally {
    win.destroy()
    rmSync(tmp, { recursive: true, force: true })
  }
}

app.dock?.hide() // macOS: a test run must never show a Dock icon or take focus
app.whenReady().then(
  () => main().then(() => app.exit(0)),
  () => app.exit(1)
).catch((e: unknown) => {
  console.error(e)
  app.exit(1)
})
app.on('window-all-closed', () => undefined)
