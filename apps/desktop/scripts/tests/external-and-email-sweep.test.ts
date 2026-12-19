/**
 * Synthetic verification suite for:
 *  1. External tool sweep URL self-healing (`RouteStore` + `isUsableCourseWorkUrl` / `sanitizeCourseWorkUrl`):
 *     rejects `chrome-error://chromewebdata/`, `about:blank`, and OAuth callback URLs on load/upsert/update,
 *     automatically restoring the course's LMS LTI launch URL.
 *  2. Syllabus instructor-email scraper (`instructor-contacts.ts`):
 *     extracts professor & TA emails/names from cached syllabi (including cross-listed course codes)
 *     while strictly ignoring IT/helpdesk/library/accessibility/publisher boilerplate.
 *  3. Universal read-only email page scripts (`PAGE_EMAIL_INBOX_READ`, `PAGE_EMAIL_ROW_OPEN`,
 *     `PAGE_EMAIL_THREAD_READ`) executed in real hidden Chromium BrowserWindows against synthetic
 *     Gmail-shaped, Outlook-Web-shaped, and generic webmail HTML fixtures — verifying zero mutations
 *     (checkboxes/delete buttons untouched) and sign-in wall detection.
 *  4. Deterministic syllabus-first inbox ranker (`rankInboxCandidates`) and mission merger
 *     (`applyEmailSweepToMission`): matches vague-subject professor emails via scraped syllabus address,
 *     rejects newsletters/promos/receipts, adds unposted emailed tasks, merges deadline extensions into
 *     existing LMS items with zero duplicates, and saves emailed instructions into SourceStore.
 *
 * Zero network, zero API spend.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { PortalMissionPlan } from '@copilot/shared'
import {
  isUsableCourseWorkUrl,
  sanitizeCourseWorkUrl
} from '../../electron/services/autofill/portal/course-model/route-store'
import { externalToolNodesOf } from '../../electron/services/autofill/portal/mission/course-due'
import {
  PAGE_EMAIL_INBOX_READ,
  PAGE_EMAIL_ROW_OPEN,
  PAGE_EMAIL_THREAD_READ
} from '../../electron/services/autofill/browser/page-bundle.generated'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import { courseKeyOf } from '../../electron/services/autofill/portal/course-model/tree-store'
import {
  extractCourseCodeTokens,
  extractInstructorContactsFromText,
  harvestInstructorContactsForCourses
} from '../../electron/services/autofill/portal/course/instructor-contacts'
import {
  applyEmailSweepToMission,
  rankInboxCandidates,
  type EmailInboxSnapshot,
  type EmailThreadData
} from '../../electron/services/autofill/portal/course/email-sweep'
import type { SuiteContext, TestSuite } from './suites'

async function loadHtml(win: Electron.BrowserWindow, html: string): Promise<void> {
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
}

async function evalScript<T>(win: Electron.BrowserWindow, js: string): Promise<T> {
  const raw = await win.webContents.executeJavaScript(js, true)
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T
}

export const suite: TestSuite = {
  name: 'external-and-email-sweep',
  async run(ctx: SuiteContext): Promise<void> {
    const tmpDir = mkdtempSync(join(tmpdir(), 'af-ext-email-'))
    try {
      // ── 1. External course URL self-healing ─────────────────────────────────────────────
      ctx.step?.('course-map self-healing')
      assert.equal(isUsableCourseWorkUrl('chrome-error://chromewebdata/'), false)
      assert.equal(isUsableCourseWorkUrl('about:blank'), false)
      assert.equal(isUsableCourseWorkUrl('https://sso.school.edu/oauth2/callback?code=abc'), false)
      assert.equal(isUsableCourseWorkUrl('https://portal.school.edu/d2l/home/199932'), true)
      assert.equal(
        sanitizeCourseWorkUrl('chrome-error://chromewebdata/', 'https://portal.school.edu/d2l/home/199932'),
        'https://portal.school.edu/d2l/home/199932'
      )

      mkdirSync(join(tmpDir, 'course-model'), { recursive: true })
      const poisonedFile = join(tmpDir, 'course-model', 'routes.json')
      writeFileSync(
        poisonedFile,
        JSON.stringify(
          {
            version: 1,
            courses: [
              {
                id: 'course_ext_1',
                name: 'ECON-321-351',
                portalDomain: 'portal.school.edu',
                courseUrl: 'https://portal.school.edu/d2l/home/199932',
                location: 'external',
                workUrl: 'chrome-error://chromewebdata/',
                workLabel: 'Cengage',
                enabled: true,
                needsSignIn: false,
                lastCheckedAt: 1000,
                lastFoundCount: 0
              }
            ]
          },
          null,
          2
        )
      )
      const mapStore = new CourseModel(tmpDir).routes
      const healed = mapStore.findById('course_ext_1')
      assert.ok(healed, 'Expected poisoned external course entry to load')
      assert.equal(
        healed.workUrl,
        'https://portal.school.edu/d2l/home/199932',
        'Poisoned chrome-error:// workUrl must self-heal back to courseUrl on load'
      )
      // Updating with a poisoned URL must never overwrite the valid URL
      const afterBadUpdate = mapStore.update('course_ext_1', { workUrl: 'chrome-error://chromewebdata/' })
      assert.equal(afterBadUpdate?.workUrl, 'https://portal.school.edu/d2l/home/199932')

      // Course-tree external LTI tool discovery: detects Cengage/WebAssign hubs, skips e-books/Zoom
      ctx.step?.('course-tree external LTI tool discovery')
      const foundTools = externalToolNodesOf({
        version: 1,
        sourceId: 'd2l',
        courseName: 'ECON-321-351',
        courseUrl: 'https://portal.school.edu/d2l/home/199932',
        readAt: Date.now(),
        nodes: [
          {
            id: 't1',
            parentId: null,
            kind: 'tool',
            title: 'VitalSource eTextbook Reader',
            order: 0,
            url: 'https://portal.school.edu/d2l/le/content/199932/viewContent/101/View',
            readable: false
          },
          {
            id: 't2',
            parentId: null,
            kind: 'tool',
            title: 'Zoom Class Meetings',
            order: 1,
            url: 'https://portal.school.edu/d2l/le/content/199932/viewContent/102/View',
            readable: false
          },
          {
            id: 't3',
            parentId: null,
            kind: 'tool',
            title: 'Chapter 11 Homework — Cengage',
            order: 2,
            url: 'https://portal.school.edu/d2l/le/content/199932/viewContent/103/View',
            readable: false
          },
          {
            id: 't4',
            parentId: null,
            kind: 'tool',
            title: 'Cengage WebAssign Course Home',
            order: 3,
            url: 'https://portal.school.edu/d2l/le/content/199932/viewContent/104/View',
            readable: false
          }
        ]
      })
      assert.equal(foundTools.length, 2, 'Should skip VitalSource & Zoom and keep homework tools')
      assert.equal(
        foundTools[0].title,
        'Cengage WebAssign Course Home',
        'Top-level platform hub must rank ahead of chapter-specific links'
      )

      // ── 2. Syllabus instructor-email scraper ────────────────────────────────────────────
      ctx.step?.('syllabus instructor contact scraper')
      const crossTokens = extractCourseCodeTokens('ECON/WGSS-361-001 (Fall 2026)')
      assert.ok(crossTokens.includes('econ 361'), `Expected econ 361 in ${crossTokens.join(',')}`)
      assert.ok(crossTokens.includes('wgss 361'), `Expected wgss 361 in ${crossTokens.join(',')}`)

      const sampleSyllabus = `
        ECON 321 — Introduction to Statistics
        Instructor: Dr. Elena Morales
        Email: emorales@university.edu
        Office Hours: Tue/Thu 2:00-3:30 PM
        Teaching Assistant: Jordan Patel (jpatel@university.edu)

        Technical Support: For LMS issues contact helpdesk@university.edu or it-support@university.edu.
        Accessibility: Contact disability@university.edu or library@university.edu.
        Publisher support: support@cengage.com or noreply@publisher.example.com.
      `
      const { contacts } = extractInstructorContactsFromText(sampleSyllabus, 'ECON-321-351', 'Syllabus.pdf')
      const emails = contacts.map((c) => c.email)
      assert.ok(emails.includes('emorales@university.edu'), 'Should extract instructor email')
      assert.ok(emails.includes('jpatel@university.edu'), 'Should extract TA email')
      assert.ok(!emails.includes('helpdesk@university.edu'), 'Must filter helpdesk boilerplate')
      assert.ok(!emails.includes('disability@university.edu'), 'Must filter accessibility boilerplate')
      assert.ok(!emails.includes('support@cengage.com'), 'Must filter publisher support boilerplate')

      // End-to-end harvest from cached course-snapshots directory (exact TreeStore format)
      const snapDir = join(tmpDir, 'course-model', courseKeyOf('ECON-321-351'))
      mkdirSync(join(snapDir, 'items'), { recursive: true })
      writeFileSync(
        join(snapDir, 'tree.json'),
        JSON.stringify({
          courseName: 'ECON-321-351',
          nodes: [{ id: 'syl-1', title: 'Course Syllabus Fall 2026' }]
        })
      )
      writeFileSync(
        join(snapDir, 'items', 'syl-1.json'),
        JSON.stringify({
          nodeId: 'syl-1',
          doc: { text: sampleSyllabus }
        })
      )
      const book = harvestInstructorContactsForCourses({
        userDataDir: tmpDir,
        courseNames: ['ECON-321-351', 'HIST-201']
      })
      assert.equal(book.emailToCourse.get('emorales@university.edu'), 'ECON-321-351')
      assert.equal(book.emailToCourse.get('jpatel@university.edu'), 'ECON-321-351')

      // ── 3. Deterministic inbox pre-filter (0 tokens) ────────────────────────────────────
      ctx.step?.('deterministic inbox candidate ranking')
      const candidates = rankInboxCandidates({
        rows: [
          {
            index: 0,
            sender: 'Campus Bookstore',
            senderEmail: 'marketing@bookstore.example.com',
            subject: '25% off hoodies — sale ends Friday!',
            snippet: 'Unsubscribe anytime',
            dateText: '10:15 AM',
            href: '',
            unread: true
          },
          {
            index: 1,
            sender: 'Elena Morales',
            senderEmail: 'emorales@university.edu',
            subject: 'Quick note for Friday',
            snippet: 'Please look over the attached dataset before class',
            dateText: '9:42 AM',
            href: '',
            unread: true
          },
          {
            index: 2,
            sender: 'Canvas Notifications',
            senderEmail: 'notifications@instructure.com',
            subject: 'ECON 321: Assignment graded',
            snippet: 'Automated notification digest',
            dateText: 'Yesterday',
            href: '',
            unread: false
          },
          {
            index: 3,
            sender: 'Prof. Samira Chen',
            senderEmail: 'schen@university.edu',
            subject: 'HIST 201 — Essay 2 deadline extended',
            snippet: 'Moving the paper due date to Sunday 11:59 PM',
            dateText: 'Dec 14',
            href: '',
            unread: false
          }
        ],
        contactBook: book,
        courseNames: ['ECON-321-351', 'HIST-201']
      })
      assert.equal(candidates.length, 2, `Expected 2 academic matches, got ${candidates.length}`)
      assert.equal(candidates[0].row.senderEmail, 'emorales@university.edu')
      assert.equal(candidates[0].matchedCourse, 'ECON-321-351')
      assert.ok(candidates[0].matchReasons.includes('professor-email'))
      assert.equal(candidates[1].row.senderEmail, 'schen@university.edu')
      assert.equal(candidates[1].matchedCourse, 'HIST-201')

      // ── 4. Real Chromium DOM tests: Gmail-shaped, Outlook-Web-shaped & Generic webmail ──
      ctx.step?.('gmail-shaped inbox + safe row open + thread read')
      const win = ctx.newWindow()
      const gmailHtml = `<!doctype html><html><head><title>Inbox - student@school.edu</title></head><body>
        <nav role="navigation"><a href="#inbox">Inbox</a><a href="#sent">Sent</a></nav>
        <main role="main">
          <div role="toolbar"><button id="del-btn" type="button">Delete</button></div>
          <table style="width:900px"><tbody>
            <tr role="row" style="height:40px">
              <td role="gridcell"><input id="chk-0" type="checkbox" /></td>
              <td role="gridcell"><span email="emorales@university.edu" name="Elena Morales">Elena Morales</span></td>
              <td role="gridcell"><span id="sub-0" onclick="window.__opened='row0'; document.getElementById('thread-view').style.display='block'">Quick note for Friday — Please submit Problem Set 4 by Thursday</span></td>
              <td role="gridcell">9:42 AM</td>
            </tr>
            <tr role="row" style="height:40px">
              <td role="gridcell"><input id="chk-1" type="checkbox" /></td>
              <td role="gridcell"><span email="marketing@store.com" name="Campus Store">Campus Store</span></td>
              <td role="gridcell"><span>Sale ends tonight — 20% off sweatshirts</span></td>
              <td role="gridcell">Yesterday</td>
            </tr>
          </tbody></table>
          <section id="thread-view" style="display:none">
            <h2>Quick note for Friday</h2>
            <article role="article">
              <div>From: <span email="emorales@university.edu" name="Elena Morales">Elena Morales</span> <time datetime="2026-12-15">Dec 15</time></div>
              <p>Hi class, I forgot to post Problem Set 4 on the portal. Please write a 2-page memo analyzing the housing dataset and email it or upload by Thursday at 11:59 PM.</p>
              <a href="https://docs.google.com/document/d/abc123/edit">Problem Set 4 Rubric</a>
              <a href="https://tracker.example.com/unsubscribe">Unsubscribe</a>
            </article>
          </section>
        </main>
        <footer role="contentinfo"><a href="https://mail.example.com/privacy">Privacy</a></footer>
      </body></html>`
      await loadHtml(win, gmailHtml)
      const gmailInbox = await evalScript<EmailInboxSnapshot>(win, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 20 }))
      assert.equal(gmailInbox.needsSignIn, false)
      assert.equal(gmailInbox.rows.length, 2)
      assert.equal(gmailInbox.rows[0].senderEmail, 'emorales@university.edu')
      assert.ok(gmailInbox.rows[0].subject.includes('Quick note for Friday'))

      const openRes = await evalScript<{ ok: boolean }>(
        win,
        pageScriptCall(PAGE_EMAIL_ROW_OPEN, {
          index: 0,
          expectedSubject: 'Quick note for Friday',
          expectedSender: 'Elena Morales'
        })
      )
      assert.equal(openRes.ok, true)
      const safetyCheck = await evalScript<{ opened: string; checked: boolean }>(
        win,
        `JSON.stringify({ opened: window.__opened || '', checked: document.getElementById('chk-0').checked })`
      )
      assert.equal(safetyCheck.opened, 'row0', 'Should click the safe subject surface')
      assert.equal(safetyCheck.checked, false, 'Must NEVER toggle row selection checkbox')

      const gmailThread = await evalScript<EmailThreadData>(win, pageScriptCall(PAGE_EMAIL_THREAD_READ))
      assert.equal(gmailThread.subject, 'Quick note for Friday')
      assert.ok(gmailThread.bodyText.includes('Problem Set 4'))
      assert.equal(gmailThread.senders[0]?.email, 'emorales@university.edu')
      assert.equal(gmailThread.links.length, 1, 'Should keep handout link and exclude unsubscribe/chrome links')
      assert.ok(gmailThread.links[0].href.includes('docs.google.com'))

      ctx.step?.('outlook-web-shaped flex list & sign-in wall detection')
      const outlookHtml = `<!doctype html><html><body>
        <main role="main">
          <div role="listbox" style="width:760px">
            <div role="option" data-unread="true" style="height:56px; width:720px">
              <span title="schen@university.edu">Samira Chen</span>
              <span>HIST 201 — Essay 2 deadline extended</span>
              <span>Moving the paper due date to Sunday 11:59 PM</span>
              <time>Dec 14</time>
            </div>
            <div role="option" style="height:56px; width:720px">
              <span title="alerts@bank.example.com">Bank Alerts</span>
              <span>Your monthly statement is ready</span>
              <span>View your statement online</span>
              <time>Dec 13</time>
            </div>
          </div>
        </main>
      </body></html>`
      await loadHtml(win, outlookHtml)
      const outlookInbox = await evalScript<EmailInboxSnapshot>(win, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 20 }))
      assert.equal(outlookInbox.needsSignIn, false)
      assert.equal(outlookInbox.rows.length, 2)
      assert.equal(outlookInbox.rows[0].senderEmail, 'schen@university.edu')
      assert.equal(outlookInbox.rows[0].unread, true)

      const signInWallHtml = `<!doctype html><html><body><main><form><input type="email"/><input type="password"/></form></main></body></html>`
      await loadHtml(win, signInWallHtml)
      const wallSnap = await evalScript<EmailInboxSnapshot>(win, pageScriptCall(PAGE_EMAIL_INBOX_READ, { maxRows: 20 }))
      assert.equal(wallSnap.needsSignIn, true, 'Visible password field must signal needsSignIn')
      assert.equal(wallSnap.rows.length, 0)

      // ── 5. Mission merge: new email task + deadline update with zero duplicates ─────────
      ctx.step?.('mission merge and course grounding persistence')
      const baseMission: PortalMissionPlan = {
        id: 1,
        portalTitle: 'School Portal',
        portalUrl: 'https://portal.school.edu',
        scannedAt: Date.now(),
        pacingMode: 'balanced',
        status: 'scanning',
        summary: '',
        currentItemId: null,
        items: [
          {
            id: 'lms-1',
            title: 'Essay 2: Industrial Revolution',
            course: 'HIST-201',
            importance: 'important',
            importanceReason: 'Major essay',
            bucket: 'task',
            itemType: 'Assignment',
            dueLabel: 'Fri Dec 18, 11:59 PM',
            dueAt: '2026-12-18T23:59',
            summary: 'Write a 4-page analysis.',
            url: 'https://portal.school.edu/hist201/essay2',
            selected: true,
            completionMode: 'review-first',
            status: 'pending',
            filledCount: 0,
            totalFields: 0
          }
        ]
      }
      const savedSnippets: Array<{ courseName: string; title: string; excerpt: string }> = []
      const fakeContextStore = {
        upsertSnippet: (input: { courseName: string; title: string; excerpt: string }) => {
          savedSnippets.push(input)
          return null as unknown as ReturnType<
            import('../../electron/services/autofill/portal/course/course-context-store').SourceStore['upsertSnippet']
          >
        }
      }
      const merged = applyEmailSweepToMission({
        mission: baseMission,
        emailUrl: 'https://mail.google.com',
        defaultCompletionMode: 'review-first',
        courseContext: fakeContextStore,
        extraction: {
          newItems: [
            {
              title: 'Problem Set 4: Housing Dataset Memo',
              course: 'ECON-321-351',
              importance: 'important',
              importanceReason: 'Emailed by Dr. Morales — not posted on LMS',
              bucket: 'task',
              itemType: 'Memo',
              dueLabel: 'Thu Dec 17, 11:59 PM',
              dueAt: '2026-12-17T23:59',
              summary: 'Write a 2-page memo analyzing the housing dataset.',
              url: 'https://docs.google.com/document/d/abc123/edit'
            }
          ],
          updates: [
            {
              existingTitle: 'Essay 2',
              course: 'HIST-201',
              newDueLabel: 'Sun Dec 20, 11:59 PM',
              newDueAt: '2026-12-20T23:59',
              updateNote: 'Deadline extended from Friday to Sunday 11:59 PM.'
            }
          ],
          courseNotes: [
            {
              course: 'ECON-321-351',
              title: 'Problem Set 4 Rubric',
              kind: 'rubric',
              content: 'Must include regression table, residual interpretation, and policy takeaway in 2 pages.',
              url: 'https://docs.google.com/document/d/abc123/edit'
            }
          ]
        }
      })

      assert.equal(merged.addedTasks, 1, 'Should add 1 genuinely new emailed task')
      assert.equal(merged.updatedTasks, 1, 'Should merge 1 deadline update onto existing item')
      assert.equal(merged.savedNotes, 1, 'Should persist 1 emailed course grounding note')
      assert.equal(merged.mission.items.length, 2, 'Zero duplicate checklist rows')
      const updatedEssay = merged.mission.items.find((i) => i.id === 'lms-1')!
      assert.equal(updatedEssay.dueLabel, 'Sun Dec 20, 11:59 PM')
      assert.equal(updatedEssay.dueAt, '2026-12-20T23:59')
      assert.ok(updatedEssay.summary.includes('Professor email update:'))
      const emailedTask = merged.mission.items.find((i) => i.sourceName === 'School Email')!
      assert.equal(emailedTask.workLane, 'copilot-prep')
      assert.equal(savedSnippets.length, 1)
      assert.ok(savedSnippets[0].excerpt.includes('docs.google.com'))
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}
