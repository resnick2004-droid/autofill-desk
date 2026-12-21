/**
 * Offline replay of the PRIVATE real-page corpus (captured by capture.mjs) through the app's own
 * extractor and page-intent logic. Local only — the corpus holds the student's data and is never
 * committed. Pages load with their scripts stripped and every network request blocked, so nothing
 * reaches the portal.
 *
 *   npm run corpus:replay                 # every saved page
 *   npm run corpus:replay -- checklist    # only pages whose file name contains "checklist"
 *   npm run corpus:replay -- discussion -v   # also list every non-navigation control and its effect
 *   npm run corpus:replay -- --capture <folder>   # the pages of a course capture instead (bench/course-capture.ts)
 */
import { app, BrowserWindow, session } from 'electron'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { classifyAutosaveSignals } from '../../electron/services/autofill/browser/autosave-guard'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import { stripNonAnswerControls } from '../../electron/services/autofill/portal/safety/non-answer-controls'
import { detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  decideEmbeddedToolForScout,
  decideEmbeddedToolForSnapshot,
  describeEmbeddedFrames
} from '../../electron/services/autofill/portal/fallback/embedded-frames'
import { buildPortalScoutScript, buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import type { PortalScoutSnapshot, UniversalActionMap } from '../../electron/services/autofill/portal/types'
import { classifyControl, type ControlEffect } from '../../electron/services/autofill/portal/safety/persist-gate'
import { detectOpenWritingTask, findRevealControl } from '../../electron/services/autofill/portal/writing/open-writing'
import { extractStudentStepsFromPrompt, extractWritingPrompt, writingLengthTarget } from '../../electron/services/autofill/portal/writing/writing-coverage'

function missionItemsById(): Map<string, { itemType?: string }> {
  try {
    const raw = JSON.parse(readFileSync(join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop', 'portal-mission.json'), 'utf8'))
    const items: Array<{ id: string; itemType?: string }> = raw.items || raw.plan?.items || []
    return new Map(items.map((i) => [i.id, i]))
  } catch {
    return new Map()
  }
}

const corpusDir = join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop', 'page-corpus')

interface CorpusPage {
  url: string
  title: string
  html: string
  capture?: { itemId?: string; title?: string; itemType?: string }
}

/**
 * Every page state a course capture saved (`POST /bench/course`, docs/live-testing.md), named by
 * the activity it was opened for: the capture's own list gives its title and item type.
 */
function capturePages(dir: string): Array<{ name: string; page: CorpusPage }> {
  const index = JSON.parse(readFileSync(join(dir, 'capture.json'), 'utf8')) as {
    assignments?: Array<{ id: string; title: string; itemType?: string }>
    pages: Record<string, { file: string; title: string; finalUrl: string }>
  }
  const listed = new Map((index.assignments ?? []).map((a) => [a.id, a]))
  return Object.entries(index.pages).map(([key, p]) => {
    // a page key is "<mode>:<activity id>::<address>" (the run it was saved in)
    const id = key.includes('::') ? key.slice(0, key.indexOf('::')).replace(/^[a-z]+:/, '') : ''
    const a = listed.get(id)
    return {
      name: `${id || 'page'}.json`,
      page: { url: p.finalUrl, title: p.title, html: readFileSync(join(dir, 'files', p.file), 'utf8'), capture: { itemId: id, title: a?.title, itemType: a?.itemType } }
    }
  })
}

/**
 * Drops scripts and inline handlers; the extractor reads the DOM as it was captured. A <base> of the
 * page's real address makes relative frame/link addresses resolve as they did live (requests to
 * them are still blocked).
 */
function inertHtml(html: string, pageUrl: string): string {
  const base = /^https?:\/\//i.test(pageUrl) ? `<base href="${pageUrl.replace(/"/g, '&quot;')}">` : ''
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<head(\s[^>]*)?>/i, (m) => `${m}<meta charset="utf-8">${base}`)
}

/** Lines that carry a calendar date (any common written form) — a count, never the text itself. */
const DATED_LINE_RE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b/i

const redact = (u: string): string => {
  try {
    const p = new URL(u)
    return `${p.host}${p.pathname}${p.search ? '?…' : ''}`
  } catch {
    return u
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const captureDir = args.includes('--capture') ? args[args.indexOf('--capture') + 1] : undefined
  const filter = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '--capture')
  const verbose = process.argv.includes('-v') || process.argv.includes('--verbose')
  const pages = (
    captureDir
      ? capturePages(captureDir)
      : readdirSync(corpusDir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => ({ name: f, page: JSON.parse(readFileSync(join(corpusDir, f), 'utf8')) as CorpusPage }))
  ).filter((x) => !filter || x.name.includes(filter))
  if (!pages.length) {
    console.log(`no pages${filter ? ` matching "${filter}"` : ''} in ${captureDir || corpusDir}`)
    return
  }
  // Offline: only the local file itself may load.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('file:') }))
  const tmp = mkdtempSync(join(tmpdir(), 'corpus-replay-'))
  const win = new BrowserWindow({ show: false, width: 1280, height: 900 })
  try {
    for (const { name: f, page } of pages) {
      const file = join(tmp, 'page.html')
      writeFileSync(file, inertHtml(page.html, page.url))
      await win.loadFile(file).catch(() => undefined)
      const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
      const snap = stripSelfTrackingControls(stripNonAnswerControls({
        ...raw,
        target: { appName: 'replay', engine: 'chromium', windowId: '0', tabId: '0', url: page.url, title: page.title },
        url: page.url,
        title: page.title,
        fields: raw.fields || [],
        figures: raw.figures || [],
        stepSubmitGroups: raw.stepSubmitGroups || []
      } as DomPageSnapshot))
      // Same hints the live task run passes (title + the checklist's item type), so replay decides like the app.
      const missionItem = page.capture?.itemType ? { itemType: page.capture.itemType } : page.capture?.itemId ? missionItemsById().get(page.capture.itemId) : undefined
      const deliv = detectDeliverablePage(snap, { titleHint: page.capture?.title, itemTypeHint: missionItem?.itemType })
      console.log(`\n■ ${f}\n  ${redact(page.url)} — "${page.title}"`)
      console.log(`  text=${snap.documentText.length} chars  fields=${snap.fields.length} (raw ${raw.fields?.length ?? 0})  questionBlocks=${snap.stepSubmitGroups?.length ?? 0}  alreadyAnswered=${snap.alreadyAnsweredCount ?? 0}  fileUpload=${Boolean(snap.hasFileUpload)}${missionItem?.itemType ? `  itemType=${missionItem.itemType}` : ''}`)
      for (const fld of snap.fields.slice(0, 12)) {
        console.log(`    field ${fld.id} ${fld.kind}: ${fld.label.slice(0, 90)}${fld.placeholder ? ` [${fld.placeholder.slice(0, 40)}]` : ''}`)
      }
      if (snap.nonAnswerControls?.length) {
        const byReason = new Map<string, number>()
        for (const c of snap.nonAnswerControls) byReason.set(c.reason, (byReason.get(c.reason) ?? 0) + 1)
        console.log(`  non-answer controls left alone: ${[...byReason].map(([r, n]) => `${r}×${n}`).join(', ')}`)
      }
      if (snap.selfTracking) {
        console.log(`  self-tracking: ${snap.selfTracking.reason}`)
        for (const e of snap.selfTracking.entries) console.log(`    to-do: ${e.slice(0, 100)}`)
      }
      // Click safety: what every visible control would do if clicked (persist gate), and for a
      // writing task the control that opens its editor.
      const map = JSON.parse(await win.webContents.executeJavaScript(buildUniversalActionMapScript())) as UniversalActionMap
      const effects: Record<ControlEffect, number> = { persist: 0, reveal: 0, navigate: 0, unknown: 0 }
      for (const e of map.elements) effects[classifyControl(e).effect] += 1
      console.log(`  clicks: persist=${effects.persist} reveal=${effects.reveal} navigate=${effects.navigate} unknown=${effects.unknown}`)
      // Controls held back by structure alone (their label would have let them through): a
      // changing request to the page's own site. Watched so the rule's reach on real pages is known.
      const byRequest = map.elements.filter((e) => e.sendsChange && classifyControl({ ...e, sendsChange: false }).effect !== 'persist')
      if (byRequest.length) console.log(`  persist by a changing request alone: ${byRequest.length} — ${byRequest.map((e) => `[${e.role}] ${e.label.slice(0, 40)}`).join(' · ')}`)
      if (verbose) {
        for (const e of map.elements) {
          const c = classifyControl(e)
          if (c.effect !== 'navigate') console.log(`    ${c.effect.padEnd(7)} [${e.role}] ${e.label.slice(0, 60)}`)
        }
      }
      const writing = detectOpenWritingTask({ title: page.capture?.title || page.title, pageText: snap.documentText })
      if (writing.isWriting) {
        const reveal = snap.fields.length === 0 ? findRevealControl(map.elements) : null
        console.log(`  writing task (${writing.kind}): ${snap.fields.length ? `${snap.fields.length} answer field(s) visible` : reveal ? `editor behind "${reveal.label}"` : 'no editor and no reveal control'}`)
        // Requirement-extraction input (portal/writing/writing-coverage.ts): the prompt only, never the thread list
        const prompt = extractWritingPrompt(snap.documentText)
        const steps = extractStudentStepsFromPrompt(prompt)
        const length = writingLengthTarget(writing, [prompt])
        console.log(`  writing prompt: ${prompt.length} of ${snap.documentText.length} chars, ${prompt.split('\n').length} line(s) — starts "${prompt.slice(0, 50).replace(/\s+/g, ' ')}…"`)
        console.log(`  writing plan (rules): length ${length.label} (${length.explicit ? 'asked' : 'default'})${steps.length ? `, student steps: ${steps.join('; ')}` : ''}`)
      }
      console.log(`  intent: ${deliv.isDeliverablePage ? `DELIVERABLE (${deliv.kind})` : 'form/other'} — ${deliv.reason}`)
      // Pages that save answers while typing (browser/autosave-guard.ts): judged from the captured page's
      // own inline scripts (stripped from the replay load), its text and autosave-labelled elements
      const inlineScripts = [...page.html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])
      const autosaveEls = [...page.html.matchAll(/\b(?:id|class)="([^"]*auto-?save[^"]*)"/gi)].map((m) => m[1])
      const autosave = classifyAutosaveSignals({ scripts: inlineScripts, text: snap.documentText, elements: autosaveEls })
      console.log(`  autosave: ${autosave.autosave ? `YES — ${autosave.signals.join('; ')} → answers prepared in a file, nothing typed` : 'no'}`)

      // Embedded tools: what the task run and the sweep would decide on this page
      const frames = raw.embeddedFrames
      console.log(`  frames: ${frames?.frames.length ?? 0} (${describeEmbeddedFrames(frames)}); own text ${frames?.ownTextLength ?? 0} chars`)
      const snapEmbedded = decideEmbeddedToolForSnapshot({ ...snap, url: page.url })
      console.log(`  embedded tool (task run): ${snapEmbedded.follow ? `FOLLOW → ${redact(snapEmbedded.url || '')}` : 'stay'} — ${snapEmbedded.reason}`)
      const scout = JSON.parse(await win.webContents.executeJavaScript(buildPortalScoutScript())) as PortalScoutSnapshot
      const scoutEmbedded = decideEmbeddedToolForScout({ ...scout, url: page.url })
      console.log(`  embedded tool (sweep):    ${scoutEmbedded.follow ? `FOLLOW → ${redact(scoutEmbedded.url || '')}` : 'stay'} — ${scoutEmbedded.reason}`)
      // What the sweep's item extraction receives (scoutPortalDashboard caps page text at 14,000 chars)
      const capped = scout.pageText.slice(0, 14_000)
      const datedLines = capped.split('\n').filter((l) => DATED_LINE_RE.test(l)).length
      const tableRows = (capped.match(/^[^\n]*\|[^\n]*$/gm) || []).length
      console.log(`  sweep input: ${scout.pageText.length} chars (${capped.length} sent), ${scout.links.length} links, ${datedLines} dated line(s), ${tableRows} table row(s), ${scout.formControlCount} form control(s)`)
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
