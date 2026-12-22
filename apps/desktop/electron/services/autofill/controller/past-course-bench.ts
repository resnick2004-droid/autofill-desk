import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, relative } from 'path'
import { detectActiveBrowserTab, type BrowserTabTarget } from '../browser-dom'
import { snapshotPastCourse, type PastCourseSnapshot } from '../bench/past-course-read'
import { createScrubber, setCourseScrubber } from '../bench/private-scrub'
import { courseSourceFor, portalFetchForTab } from '../portal/course/course-context'
import { D2L_GRADE_KEYS, d2lDueLayoutPages, readD2lEnrolledCourses, readD2lPrivateWords, type EnrolledCourse } from '../portal/course/connectors/d2l-student'
import type { CourseSourceContext } from '../portal/course/course-source'
import { readDocument } from '../portal/documents/document-reader'
import { liveGroundingBrowser } from '../portal/fallback/grounding-browser'
import { ROUTE_NAME_MAX } from '../portal/course-model/route-store'
import type { BenchContext } from './contexts'

/** A course in the list the bench returns: past when its end date has gone by. */
export type ListedCourse = EnrolledCourse & { past: boolean }

/**
 * Dev only (docs/live-testing.md "Past courses"): the student's courses on the portal, past ones
 * included, and each chosen course saved as a course snapshot for the offline eval with the
 * student's name, classmates' names and grades taken out (bench/past-course-read.ts). Read-only, in
 * the app's own browser, in tabs never shown; no model is asked. Everything saved stays in the
 * private data folder under benchmark/past-courses/.
 */
export class PastCourseBench {
  private running = false
  private last: ListedCourse[] = []

  constructor(private readonly ctx: BenchContext) {}

  private get root(): string {
    return join(app.getPath('userData'), 'benchmark', 'past-courses')
  }

  private async start(signal: AbortSignal): Promise<{ tab: BrowserTabTarget; home: string; origin: string } | { error: string }> {
    const appStart = await this.ctx.appBrowserStart(signal, 'Bench')
    if (appStart && 'error' in appStart) return { error: appStart.error }
    const tab = appStart ? appStart.tab : await detectActiveBrowserTab()
    const home = this.ctx.store.getSettings().portalHomeUrl || tab?.url || ''
    if (!tab || !/^https:\/\//i.test(home)) return { error: 'no signed-in portal tab to read through' }
    return { tab, home, origin: new URL(home).origin }
  }

  private context(tab: BrowserTabTarget, courseUrl: string, signal: AbortSignal): CourseSourceContext {
    return {
      fetch: portalFetchForTab({ ...tab, url: courseUrl }, (js) => liveGroundingBrowser.read(tab, js), courseUrl),
      readDocument,
      signal,
      onLog: (level, msg) => this.ctx.log(level, `[Past courses] ${msg}`)
    }
  }

  /** Every course the student is enrolled in, oldest end date last. Saved as courses.json (no names of people). */
  async listCourses(): Promise<{ ok: boolean; error?: string; courses?: ListedCourse[] }> {
    if (this.running) return { ok: false, error: 'a past-course read is running' }
    const ctl = new AbortController()
    const at = await this.start(ctl.signal)
    if ('error' in at) return { ok: false, error: at.error }
    const courses = await readD2lEnrolledCourses(at.origin, this.context(at.tab, at.home, ctl.signal))
    if (!courses) return { ok: false, error: "the portal's course list could not be read (only D2L Brightspace is known here)" }
    const now = Date.now()
    this.last = courses
      .map((c) => ({ ...c, past: Boolean(c.endsAt && Date.parse(c.endsAt) < now) }))
      .sort((a, b) => (b.endsAt ?? '9999').localeCompare(a.endsAt ?? '9999'))
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    writeFileSync(join(this.root, 'courses.json'), JSON.stringify({ at: new Date(now).toISOString(), courses: this.last }, null, 1), { mode: 0o600 })
    return { ok: true, courses: this.last }
  }

  /**
   * Saves each listed course (by org unit id) as a snapshot under past-courses/<course>/snapshot,
   * in the background; the result is past-courses/report.json. Each course is also added to the
   * course map and its scrubber is kept, in memory, for as long as the app runs, so its pages can
   * be captured next: past-courses/<course>/capture-request.json is the `POST /bench/course` body
   * that does it (each page as it opens, nothing clicked, no model, saved through the scrubber).
   */
  startSnapshots(ous: string[]): { ok: boolean; error?: string } {
    if (this.running) return { ok: false, error: 'a past-course read is running' }
    const chosen = this.last.filter((c) => ous.includes(c.ou))
    if (!chosen.length) return { ok: false, error: 'no listed course has those ids: GET /bench/enrolled-courses first' }
    this.running = true
    void this.snapshots(chosen)
      .catch((err: unknown) => this.ctx.log('warn', `[Past courses] stopped: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`))
      .finally(() => {
        this.running = false
      })
    return { ok: true }
  }

  private async snapshots(chosen: ListedCourse[]): Promise<void> {
    const ctl = new AbortController()
    const at = await this.start(ctl.signal)
    if ('error' in at) throw new Error(at.error)
    const report: Array<{ ou: string; course: string; outcome: string; result?: Omit<PastCourseSnapshot, 'items'> & { items: number } }> = []
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    for (const c of chosen) {
      const name = c.name.slice(0, ROUTE_NAME_MAX).trim()
      const ctx = this.context(at.tab, c.courseUrl, ctl.signal)
      const source = courseSourceFor(c.courseUrl)
      const words = source ? await readD2lPrivateWords(c.courseUrl, ctx) : null
      if (!source || !words) {
        report.push({ ou: c.ou, course: name, outcome: source ? "the student's own record is not readable here: nothing saved" : 'no course reader for this address' })
        continue
      }
      const scrubber = createScrubber(words, D2L_GRADE_KEYS)
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || c.ou
      this.ctx.log('info', `[Past courses] ${name}: reading (classmates from ${words.classmatesFrom}: ${words.classmates.length}; own grade values: ${words.grades.length})`)
      const snap = await snapshotPastCourse({
        source,
        course: { name, courseUrl: c.courseUrl },
        fetch: ctx.fetch,
        readDocument,
        scrubber,
        dir: join(this.root, slug, 'snapshot'),
        origin: at.origin,
        signal: ctl.signal,
        onLog: ctx.onLog
      })
      if (!snap) {
        report.push({ ou: c.ou, course: name, outcome: 'the course is not readable (the portal gave no table of contents)' })
        continue
      }
      this.ctx.courseModel.routes.upsert({ name, portalDomain: new URL(c.courseUrl).host, courseUrl: c.courseUrl, location: 'course-page', enabled: true })
      setCourseScrubber(name, scrubber)
      // what the page capture is sent: the due-date layouts, then each activity's own page. Not a
      // discussion topic's: opening one in the portal can mark its posts read, which the teacher sees
      // in the student's progress; its words are in the snapshot already.
      const layouts = d2lDueLayoutPages(at.origin, c.ou).map((p) => ({ ...p, itemType: 'Page', isDeliverable: false }))
      const pages = snap.items.filter((i) => i.itemType !== 'Discussion')
      writeFileSync(join(this.root, slug, 'capture-request.json'), JSON.stringify({ mode: 'capture', course: name, ai: false, only: 'pages', scrub: true, assignments: [...layouts, ...pages] }, null, 1), { mode: 0o600 })
      const { items, ...rest } = snap
      report.push({ ou: c.ou, course: name, outcome: snap.replay.same ? 'saved, replays the same' : 'saved, replays differently', result: { ...rest, dir: relative(this.root, rest.dir), items: items.length } })
      this.ctx.log(
        snap.replay.same ? 'success' : 'warn',
        `[Past courses] ${name}: ${snap.saved} answers saved, ${snap.live.activities} activities (${snap.live.dated} dated), ${snap.live.files} files; ` +
          `left out ${snap.leftOutPrivate} naming someone, ${snap.leftOutTooLarge} too large; ${snap.notFetched} not fetched; replay ${snap.replay.same ? 'the same' : snap.replay.differences.join('; ')}`
      )
      writeFileSync(join(this.root, 'report.json'), JSON.stringify({ at: new Date().toISOString(), courses: report }, null, 1), { mode: 0o600 })
    }
    writeFileSync(join(this.root, 'report.json'), JSON.stringify({ at: new Date().toISOString(), courses: report, done: true }, null, 1), { mode: 0o600 })
  }

  /** The last report, as saved (no names of people: the snapshot counts and the courses' own names). */
  report(): { ok: boolean; running: boolean; report?: unknown } {
    try {
      return { ok: true, running: this.running, report: JSON.parse(readFileSync(join(this.root, 'report.json'), 'utf8')) }
    } catch {
      return { ok: true, running: this.running }
    }
  }
}
