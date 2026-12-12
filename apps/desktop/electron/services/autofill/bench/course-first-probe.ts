/**
 * Dev only (dev-harness `POST /bench/course-first`): the course-first lookup run LIVE and READ-ONLY
 * for a list of assignments, through whichever browser the app is set to use, so the result can be
 * set beside what the offline eval gets from saved pages (roadmap A4, "parity").
 *
 * For each assignment: its page is opened in a tab that is never shown, read with the app's own
 * extractor and scout, and closed; the course connector GETs the course tree and the items the
 * selection picks. Nothing is clicked, typed or saved on the portal, no tab is put on screen and
 * no model is asked (the visible-tab and screen-reading steps of a real run are left out). The
 * course is read into a throwaway store, so every read is made now, never served from an earlier
 * one.
 *
 * The report holds what the eval saves per case (`course-first.json`): how the item was placed and
 * each packed source's title, role, size and whether it went whole. It stays in the private app
 * data folder.
 */
import { buildExtractorScript } from '../browser/dom-extractor'
import type { BrowserTabTarget } from '../browser/types'
import { gatherCourseFirst } from '../portal/course/course-context'
import { loginWallReason } from '../portal/course/course-discovery'
import type { CourseSnapshotStore } from '../portal/course/course-snapshot-store'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import { buildPortalScoutScript } from '../portal/mission/page-scripts'
import type { PortalScoutSnapshot } from '../portal/types'
import type { CapturedAssignment } from './course-capture'

export interface CourseFirstProbeCase {
  id: string
  title: string
  /** 'ok' · 'no-result' (no connector, or the course had nothing) · 'signed-out' · 'not-opened' · 'error' */
  outcome: 'ok' | 'no-result' | 'signed-out' | 'not-opened' | 'error'
  placement?: string
  packed?: Array<{ title: string; role: string; chars: number; whole: boolean }>
  left?: Array<{ title: string; why: string }>
  pageChars?: number
  ms: number
  log: string[]
  error?: string
}

/** Host and path of an address, never its query string. */
function pathOnly(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`
  } catch {
    return ''
  }
}

export async function runCourseFirstProbeCase(p: {
  browser: GroundingBrowser
  fromTab: BrowserTabTarget
  assignment: CapturedAssignment
  course: string
  courseUrl: string
  store: CourseSnapshotStore
  signal: AbortSignal
}): Promise<CourseFirstProbeCase> {
  const { browser, assignment: a } = p
  const started = Date.now()
  const log: string[] = []
  const base = { id: a.id, title: a.title, log }
  // An item that lives on another site (an outside homework tool) is NEVER opened here: opening one
  // can start an attempt. The course is then read for it through the connector alone, from the
  // portal tab the probe started from.
  const onPortal = hostOf(a.url) !== '' && hostOf(a.url) === hostOf(p.courseUrl)
  const opened = onPortal ? await browser.open(p.fromTab, a.url, p.signal, 30_000) : null
  if (onPortal && !opened) return { ...base, outcome: 'not-opened', ms: Date.now() - started }
  const tab = opened ?? p.fromTab
  if (!onPortal) log.push('item page on another site: not opened')
  try {
    let pageText = ''
    let scout: PortalScoutSnapshot | null = null
    if (opened) {
      try {
        pageText = (JSON.parse(await browser.read(tab, buildExtractorScript())) as { documentText?: string }).documentText || ''
      } catch {
        pageText = ''
      }
      try {
        scout = JSON.parse(await browser.read(tab, buildPortalScoutScript())) as PortalScoutSnapshot
      } catch {
        scout = null
      }
      const wall = scout ? loginWallReason({ ...scout, pageText: scout.pageText || pageText }) : null
      if (wall) {
        return { ...base, outcome: 'signed-out', log: [`read as a sign-in wall: ${wall}`, `page text ${(scout?.pageText || pageText).length} chars, ${scout?.formControlCount ?? 0} form control(s)`, `settled on ${pathOnly(scout?.url || '')} · same page as asked: ${pathOnly(scout?.url || '') === pathOnly(a.url)} · title ${(scout?.title || '').slice(0, 50)}`], ms: Date.now() - started }
      }
    }
    const cf = await gatherCourseFirst(
      {
        tabTarget: tab,
        courseName: p.course,
        courseUrl: p.courseUrl,
        assignmentTitle: a.title,
        itemType: a.itemType,
        pageText,
        pageUrl: opened ? tab.url : a.url,
        itemUrl: a.url,
        pageLinks: scout?.links,
        isDeliverable: a.isDeliverable,
        signal: p.signal
      },
      {
        store: p.store,
        browser,
        allowLiveFetch: true,
        onLog: (_lvl, msg) => {
          if (log.length < 80) log.push(String(msg).slice(0, 300))
        }
      }
    )
    if (!cf) return { ...base, outcome: 'no-result', pageChars: pageText.length, ms: Date.now() - started }
    return {
      ...base,
      outcome: 'ok',
      placement: cf.placement.how,
      packed: cf.packed.map((s) => ({ title: s.title, role: s.role, chars: s.chars, whole: s.whole })),
      left: cf.left.map((l) => ({ title: l.title, why: l.why })),
      pageChars: pageText.length,
      ms: Date.now() - started
    }
  } catch (e) {
    return { ...base, outcome: 'error', error: (e instanceof Error ? e.message : String(e)).slice(0, 200), ms: Date.now() - started }
  } finally {
    if (opened) await browser.close(opened).catch(() => undefined)
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return ''
  }
}
