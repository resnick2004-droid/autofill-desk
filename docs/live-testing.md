# Live testing runbook (real portal, dev build)

For agents verifying a change end to end on the owner's real school portal. Get the owner's OK before
driving their browser, use **Review First** only, and touch only the item they name.

## 1. Restart the app on the current code

```bash
ps -axo pid,lstart,command | grep "MacOS/Electron \." | grep -v grep   # stale instance? note start time
kill -TERM <electron pid> <electron-vite pid>                           # tray instances survive ⌘Q
npm run dev >> /path/to/scratch/dev-app.log 2>&1                        # run in the background
```

Confirm the new Electron start time is **after** your last edit to `apps/desktop/electron/`.

## 2. Drive it through the dev harness (`http://127.0.0.1:17923`, dev builds only)

```bash
curl -s http://127.0.0.1:17923/health                       # mission items: id, selected, mode, status
curl -s -X POST http://127.0.0.1:17923/student/ui -H 'Content-Type: application/json' \
  -d '{"target":"desk","script":"window.autofillApi.runMission().then(()=>\"started\")"}'
```

Useful renderer calls (`script` runs in the desk window):
- `window.autofillApi.runDailySweep()` — scan the portal and rebuild the checklist
- `window.autofillApi.bulkUpdateMissionItems(ids, { selected: false })`
- `window.autofillApi.updateMissionItem(id, { selected: true, completionMode: 'fill-and-review' })`
- `window.autofillApi.runMission()` — returns immediately; watch the log. It runs the checked tasks
  still to do: a finished task (ready for review, done, prepared) is left out.
- `window.autofillApi.runMission({ itemIds: [id] })` — runs exactly that task again, finished or not
  (the Check page's "Do it again")

`POST /student/screenshot` captures the app (`target`: `desk` · `overlay` · `hud` · `browser` (the mock
browser) · `portal-tab`). A window target waits until its page has drawn its current state, even when
the window is covered, minimized or hidden, so a picture taken right after a click shows that click's
result. **Never call `/student/reset`** — it wipes real state.

### Seeing the app's own browser tab (read only)

```bash
curl -s -X POST http://127.0.0.1:17923/student/screenshot -H 'Content-Type: application/json' \
  -d '{"target":"portal-tab","outPath":"/tmp/…/tab.png"}'   # the page of the tab the last task worked in
curl -s http://127.0.0.1:17923/browser/tab-fields         # the answer fields the app sees in that tab
```

- Both read the app-browser tab the last task worked in, else the app tab used most recently (404 when
  the app browser has no tab on a web address; the student's own browser is not reachable this way).
  The tab is not shown, not brought forward and not changed (`capturePage` with `stayHidden`).
- `tab-fields` lists the controls the app's own last read stamped (`data-af-id`): per field its label,
  kind, whether it is a rich-text box, the length of its text and its first 60 characters (never
  more), whether the app wrote it, and for a rich-text box the counts of paragraphs, list items and
  links and `rawMarkdown` (its text still shows `**`, `#`, `- `, `[..](..)` marks: the box got the raw
  text instead of its formatting). `stamped: false` means the app has not read that page yet. A tab
  held by a page pop-up answers 409 (nothing runs there until the student answers it).
- In-page code: the page-script entry `tab-fields` (`page-scripts/src/browser/tab-fields.ts`). Dev
  builds only, like the rest of the harness. Covered by `npm run test:transport` on a local page.
- `curl -s http://127.0.0.1:17923/browser/tab-dialog` — a dialog the page has open over itself in
  that same tab (`dialog.open`, its name) and what the probe made of every dialog element it saw:
  role, declared modal or not, page outside hidden or not, page out of the pointer's reach or not,
  shown or not, size. Read only; nothing is clicked.
`POST /run-cengage` (an older scoped helper) runs **Review First** whatever mode it is sent, and when
it is sent none: a harness run is an agent's run (`agentRunMode` in `portal/safety/persist-gate.ts`). Only
the owner lifts that, by starting the app with `AUTOFILL_DEV_ALLOW_SUBMIT=1`.

### Browser transport (app's own browser vs. the student's browser)

```bash
curl -s http://127.0.0.1:17923/browser/transport     # {"transport":"student-browser","portalHomeUrl":"…","signIn":{"state":"not-set-up","checking":false}}
curl -s -X POST http://127.0.0.1:17923/browser/transport -H 'Content-Type: application/json' \
  -d '{"transport":"app-browser"}'                    # or "student-browser" (default)
curl -s -X POST http://127.0.0.1:17923/browser/transport -H 'Content-Type: application/json' \
  -d '{"portalHomeUrl":"https://…"}'                  # the school portal's address: https only ("" clears it)
curl -s http://127.0.0.1:17923/browser/sign-in        # last known signed-in state (no page opened)
curl -s 'http://127.0.0.1:17923/browser/sign-in?check=1'  # check again: opens the portal home in a tab never shown
curl -s -X POST http://127.0.0.1:17923/browser/sign-in -H 'Content-Type: application/json' \
  -d '{}'                                             # visible sign-in window at the saved portal address
curl -s -X POST http://127.0.0.1:17923/browser/sign-in -H 'Content-Type: application/json' \
  -d '{"url":"https://…"}'                            # visible sign-in window at that address (https only)
```

- `browserTransport` and `portalHomeUrl` are saved in `config.json` and are also set from Settings →
  General → *Your School* ("Use my own browser" / "Use AutoFill Desk's browser", the portal address,
  "Sign in to your school"). `browserTransport` decides only calls that name no tab; a tab of the
  app's browser always goes to the app's browser and a tab of the student's browser always to
  AppleScript (`browser/transport.ts`). A sweep in the student's-browser mode may still fill
  `portalHomeUrl` from the portal tab, as before.
- Signed in or not (`signIn.state`: `not-set-up` · `signed-out` · `signed-in`) is decided from what
  opening the portal home does, never from the site's markup: the page that settles on another
  registrable site, carries a password field (shown or folded away), or is the same page a visitor
  with no session gets at that address, is signed out (`browser/app-browser-start.ts`; the
  visitor's page is read in a memory-only session, in a window never shown).
- With the app's browser chosen, Daily Sweep, Run, Find/Map classes, a class check, a sources scan and
  Quick-Fill's course lookup start from the most recently used app tab on the portal's site, else a
  new tab never shown at `portalHomeUrl`. Signed out: nothing starts, the status bar says "Sign in to
  your school to continue" with a **Sign in** button; the sign-in window is never opened by itself.
- The sign-in window opens in the app's own session (`persist:portal`). The student signs in by hand;
  the app never types, reads or stores a password. Every other app-browser window is never shown.
  **An agent never signs in for the owner**: opening the window is fine, the signing in is the owner's.
- A page pop-up (alert / confirm / prompt) in an app-browser tab shows on the status bar with the
  page's site, its message and its buttons; work on that tab waits for the answer (5 min at most,
  then the task is flagged). **Only the student's click answers it**: no harness endpoint answers a
  pop-up, and `POST /student/ui` on the `overlay` target is refused (409) while one waits.
- Local check of the app browser itself, no app and no outside site:
  `npm run test:transport` (its own throwaway profile under the OS temp folder, two phases with a
  restart in between). It includes a local portal and a local sign-in page on another origin
  (signed out → the test posts its own local form → signed in), a start with no tab, a GET through
  the session, and a `confirm()` answered only through the status bar's own handler.

## 3. Watch the run

Filter the app log for `[Grounding]`, `[Mission]`, `[Autopilot]`, errors and `429`. New deliverables land
in `~/Documents/AutoFill Deliverables/<course> - <title>/` (`.pptx`, `.docx`, script `.md`, and
`.blueprint.json`, which the Refine box uses).

## 4. Check what grounding actually saved

`~/Library/Application Support/@copilot/desktop/course-model/<course>/sources.json` holds saved readings per
course (the saved pages are `tree.json` and `items/` beside it, the concepts `model.json`). Inspect excerpts, not just lengths: viewer toolbars, glyph noise and repeated footers have all
masqueraded as "readings" before. Back the file up before editing it, and only edit with the app
stopped (it keeps each course's sources in memory and rewrites the file).

## 5. Read-only browser probes

To see how a real page is built, open it in a **new background tab** via AppleScript, run a read-only
script, and close the tab. Never click submit-type controls in a probe. Generate probe scripts from the
app's own builders where possible so you test the exact code that ships.

## 6. Real-page corpus (private, offline replay)

Mock portals are not evidence. To test against real page structure without touching the portal,
capture pages read-only and replay them offline:

```bash
node apps/desktop/scripts/page-corpus/capture.mjs --items pm_12_1,pm_12_2   # checklist item ids
node apps/desktop/scripts/page-corpus/capture.mjs --url https://… --name some-page
npm run corpus:replay [-- <name filter>]
```

- Capture opens each page in a background Chrome tab, serializes it (open shadow roots as declarative
  shadow DOM, same-origin iframes, live checkbox/value state), and closes the tab. No clicks, no typing.
- Pages are saved to `~/Library/Application Support/@copilot/desktop/page-corpus/`. They contain the
  student's personal data: **never copy them into the repo, a fixture, a log or a chat.** Turn what
  you learn into a synthetic regression case instead.
- Replay loads each page with scripts stripped and all network blocked, runs the app's own extractor
  and page-intent logic, and prints fields, to-do entries and the detected intent.
- The serializer records what the live layout hid (`data-af-h`: display:none, visibility:hidden,
  screen-reader-only, text with no box); replays restyle those so extraction sees what the student saw.

### Course-first live check (read-only, through the app's own browser)

What the real build gathers for an assignment today, on the live portal, with no model call and
nothing written: the item's page is read in a tab that is never shown, then `gatherCourseFirst`
runs with live fetch on and a throwaway snapshot store.

```bash
curl -s -X POST http://127.0.0.1:17923/bench/course-first -H 'Content-Type: application/json' \
  -d '{"course":"ECON-320-351","courseUrl":"https://…","assignments":[{"id":"d_1","title":"…","url":"https://…","itemType":"Discussion","isDeliverable":false}]}'
```

- Needs the app's own browser chosen and signed in (Settings → Your School). `courseUrl` is used
  when the course map is empty (no sweep yet).
- **An item page on another site than the course is never opened** (a homework tool can start an
  attempt on open); the case then reports the course tree only.
- `"reader":"outline"` leaves the portal's connector out, so the generic outline reader
  (`portal/course/outline-source.ts`) reads the course by opening each entry of its table of
  contents: the way to run that reader on a portal that has a connector, and to set its outline
  beside the connector's tree (each case carries `tree`: every unit's title with the titles of what
  it holds). The same option on `POST /bench/course` (`"mode":"capture"`) saves that walk for the
  eval. The product never leaves a connector out.
- `"look":true` (no assignments needed) only reads the table of contents that reader would walk
  and saves its entries to `<course>--outline-look.json`: nothing is clicked. **Do this first on a
  portal the outline reader has not walked before**, and check that every entry is a unit of the
  course before running a walk there.
- Result per case: outcome, placement, what was packed (title, role, characters, whole or cut) and
  what was left out and why — the same shape as an eval run's `course-first.json`, so the two can
  be compared line by line. Written to `<app data>/benchmark/course-first-live/<course>.json`
  (private, never committed). A first whole-course task on a scan-heavy course can take many
  minutes: text recognition runs once per document.

### What the course data says is due, and the shape of a portal answer (read-only)

```bash
curl -s http://127.0.0.1:17923/bench/due-list            # per mapped class: activities, dated, upcoming
curl -s -X POST http://127.0.0.1:17923/bench/portal-get-shape -H 'Content-Type: application/json' \
  -d '{"path":"/…"}'                                     # status, type, size, field names and list lengths
```

- `due-list` reads each mapped class's due list through its connector (no page opened, no model
  call) and saves the activities with their due dates, the student's state of each (done, exempt,
  open, unknown), whether it is still taken and whether the checklist would list it, to
  `<app data>/benchmark/course-first-live/due-list.json`: the reference a sweep's checklist is
  compared with. Where the portal keeps a second record of the student (own grade entries), the
  log line `[Bench] … states against the student's own results` counts how the two agree.
- `portal-get-shape` makes one GET on the portal's own site through the signed-in tab and returns
  only the shape of the answer, never its values: for working out what a portal's data interface
  offers before a connector reads it.

### Canvas test bed (the open-source Canvas, run on this machine)

A real Canvas with an invented course and a test student, for everything the Canvas work needs a
signed-in student for. It is the software schools run, not their site: nothing here touches a real
account. Free; needs about 15 GB of disk and 8 GB of memory while it runs.

```bash
bash apps/desktop/scripts/testbeds/canvas/setup.sh        # once, about an hour: Homebrew colima +
                                                          # docker, Canvas's stable branch, built and
                                                          # started at http://localhost:3000
python3 apps/desktop/scripts/testbeds/canvas/seed.py      # once: the invented course, a test student
                                                          # and classmate, the student's read token
npm run testbed:canvas                                    # the app's Canvas reader against it, GET only
```

- Everything the instance needs (the clone, the throwaway admin password and tokens, the seed
  result) lives in `~/canvas-lms-testbed/`, outside the repo. The seed and the probe refuse any
  address that is not this machine.
- The course ("HIST 210 Maritime Trade") holds what a reader has to cope with: a syllabus with
  format rules, a module of twelve items, more than ten pages, PDF / DOCX / PPTX readings, an
  unpublished module and assignment, a paper with a rubric, a graded discussion with a classmate's
  entry, a quiz (never started), one piece of work already handed in and one overdue. A concluded
  course from a past term sits beside it.
- `npm run testbed:canvas` reads the course, single items and the due list with the test student's
  token and prints one line per check (25 on 2026-12-12). It reads through the reader's own fetch
  seam, not through the app's browser tab.
- The seed is not repeatable on one instance (a second run makes a second course).
- A fresh student, for a run that may start something (a quiz attempt cannot be taken back):
  `python3 apps/desktop/scripts/testbeds/canvas/seed.py --add-student en --locale en`. The local
  Canvas shows its pages in Arabic to a student with no language set: keep one of each.
- **The app against it:** `bash apps/desktop/scripts/testbeds/canvas/app.sh` (first student) or
  `CANVAS_TESTBED_STUDENT=en bash …/app.sh` starts a second AutoFill Desk on its own data folder
  (`~/canvas-lms-testbed/app-data[-label]`), harness on port 17971, the app's own browser pointed
  at the local Canvas and signed in as that student from Canvas's one-time session address
  (`POST /testbed/open-local`; no password typed). The first-run flow starts by itself. Nothing of
  the student's real app is read or changed, and submitting stays off as in any agent run. Stop
  it with `kill $(lsof -ti tcp:17971 -sTCP:LISTEN)`.
- **Canvas cases for the offline eval** (the course is invented, so nothing here is private):
  1. the course as the reader saw it:
     `CANVAS_TESTBED_SNAPSHOT_DIR=~/canvas-lms-testbed/snapshot npm run testbed:canvas`;
  2. the task pages, saved read-only by the test-bed app: `POST /bench/course` on port 17971 with
     `{"mode":"capture","course":"…","ai":false,"assignments":[{id,title,url,itemType,isDeliverable,handIn,handInFileTypes}]}`
     (the ids, titles and addresses of its checklist items, and how each is handed in as the item
     carries it — `"handIn":["text"]` for a typed-text assignment — so the capture judges the page
     as the run does; the route takes an http address on this machine only in an app on its own
     data folder). A typed-text page whose editor sits behind a control no word rule knows ("Start
     Assignment" in the page's own language) needs `"ai":true`: the capture then asks the task
     chooser for that control as the run does, presses it only where a Review First run would
     (the gate at the chooser's stage, which lets that pick open the editor), and saves the editor
     state marked as the chooser's pick (docs/quality/process.md §0). With
     `"ai":false` it logs "no compose / new-post control" and saves no editor state;
  3. `python3 apps/desktop/scripts/testbeds/canvas/make-cases.py` copies both into the eval set
     and writes each case's `case.json` and `expected.json` (the sheets are in that script);
  4. once per new case: `npm run eval -- --case <id> --record`, then `npm run eval -- --case <id>`.
  The quiz case has pages of its own: the test student with the open attempt (`s3`; a fresh one
  needs `seed.py --add-student <label>` and the attempt opened through Canvas's API as test setup)
  runs the app (`CANVAS_TESTBED_STUDENT=s3 …/app.sh`), and the capture is sent with
  `"label":"quiz"` and the address of the question page (`…/quizzes/<id>/take`, a GET that shows
  an open attempt and starts none). `make-cases.py` copies that capture to its own folder.
- `curl -s http://127.0.0.1:17971/browser/tab-actions` lists the controls of the tab the last task
  worked in with the click gate's verdict on each (effect, reason, whether Review First may click);
  it works on port 17923 too. Nothing is clicked.
- Stop it: `(cd ~/canvas-lms-testbed/canvas-lms && docker-compose stop); colima stop`. Start it
  again: `colima start && (cd ~/canvas-lms-testbed/canvas-lms && docker-compose up -d web jobs)`.
  Remove it for good: `colima delete; rm -rf ~/canvas-lms-testbed`.

### Moodle test bed (the open-source Moodle, run on this machine)

The same invented course on a real Moodle (5.0, the stable branch), for the Moodle work. It is the
software schools run, not their site: nothing here touches a real account. Free; about 2 GB of
disk. It runs in the same colima VM as the Canvas test bed and can run beside it.

```bash
bash apps/desktop/scripts/testbeds/moodle/setup.sh        # once, about ten minutes: Moodle and its
                                                          # database in two containers, started at
                                                          # http://localhost:8080 (this machine only)
python3 apps/desktop/scripts/testbeds/moodle/seed.py      # the invented course and two students;
                                                          # repeatable (a new run makes it again)
npm run testbed:moodle                                    # the app's Moodle reader against it, GET only
bash apps/desktop/scripts/testbeds/moodle/app.sh          # a second AutoFill Desk signed in as the
                                                          # test student, harness on port 17972
bash apps/desktop/scripts/testbeds/moodle/state.sh        # what Moodle has on record for the invented
                                                          # students (hand-ins, attempts, posts, drafts)
```

- Everything the instance needs (the compose file, the throwaway passwords, the one-time sign-in
  key, the seed result) lives in `~/moodle-testbed/`, outside the repo. No folder of this computer
  is shared with the containers.
- The course ("HIST 210 Maritime Trade", made by Moodle's own data generator, no page driven) holds
  what a reader has to cope with: a syllabus page with format rules, lecture-note pages, PDF / DOCX /
  PPTX files, a folder of two files, a note set into a week, a link to an outside site, typed-text
  assignments (one handed in, one overdue and still open, one due soon), a paper handed in as a PDF
  with a rubric and a handout, a hidden assignment, a forum with a due date and a classmate's
  discussion, a quiz the student has finished and one never started. A course from a past term sits
  beside it.
- The test student has no usable password. `seed.py` puts a sign-in page of the test bed's own
  (`testbed-login.php`) into the local Moodle: it signs an invented student in for the instance's
  one-time key and refuses a site administrator. `app.sh` opens it once through
  `POST /testbed/open-local`; the key is never printed.
- `npm run testbed:moodle` signs the test student in through that page, reads the course, every
  readable item and the due list through the reader's own fetch seam, and prints one line per check
  (33 on 2026-12-12). With `MOODLE_TESTBED_SNAPSHOT_DIR=<folder>` it also saves every answer as a
  course snapshot for an offline eval case.
- **Moodle cases for the offline eval**, as for Canvas: (1) the snapshot,
  `MOODLE_TESTBED_SNAPSHOT_DIR=~/moodle-testbed/snapshot npm run testbed:moodle`; (2) the task
  pages, `POST /bench/course` on port 17972 with `"mode":"capture","ai":true` and the checklist
  items' ids, titles, addresses and hand-in; (3)
  `python3 apps/desktop/scripts/testbeds/moodle/make-cases.py` (the sheets are the Canvas script's:
  same seed); (4) once per new case `npm run eval -- --case <id> --record`. For a course a
  connector serves, a capture also runs the course-first lookup once through the recording browser
  (read-only, no model), so the pages only that path reads are saved too.
- `state.sh` is the check after any run of the app here: the record must equal what it was before
  (nothing saved, sent or started).
- A course hidden from students (the error page Moodle shows in place, 2026-12-21): as the site
  administrator, set the course's visibility to Hide. Each of its activity addresses then answers
  Moodle's notice page, status 200, at that same address. Show it again afterwards. A hidden activity
  in a visible course answers differently: a 303 redirect to the course page, with an alert above the
  course's other activities. The seed's "Week 4 Response (not open yet)" is one; it is on a student's
  checklist only if it is shown while the checklist is built (as the site administrator, show it,
  build the checklist, hide it again, then run its task).
- Stop it: `(cd ~/moodle-testbed && docker-compose stop)`. Start it again: `colima start &&
  (cd ~/moodle-testbed && docker-compose up -d)`. Remove it for good:
  `(cd ~/moodle-testbed && docker-compose down -v); rm -rf ~/moodle-testbed`. Stop its app with
  `kill $(lsof -ti tcp:17972 -sTCP:LISTEN)`.

### Practice courses (two full-size courses on each test bed)

Two courses beside the invented HIST 210, on both beds, made from openly licensed material: **ECON 101
Principles of Microeconomics** (problem-solving; OpenStax text, CC BY 4.0; homework, quizzes and exams
modelled on MIT OpenCourseWare 14.01) and **SOC 201 Introduction to Sociology: Reading Seminar**
(reading and seminar; OpenStax text, CC BY 4.0). Each has 12 weekly modules, 300+ reading pages (24 of
them image-only scanned PDFs), slides as `.pptx` and PDF, discussions, papers with rubrics, a timed
one-attempt quiz, a multi-part homework set, an exam date in the syllabus and a second student.

- **Seed (one command per bed, from scratch; bed running):**
  `python3 apps/desktop/scripts/testbeds/canvas/seed-practice.py` and
  `python3 apps/desktop/scripts/testbeds/moodle/seed-practice.py` (npm: `seed:canvas-practice`,
  `seed:moodle-practice`). The material is downloaded at seed time into the bed's `practice-content/`;
  the repo holds only the scripts and `testbeds/practice-courses/manifest.json` (every source, its
  licence and what it is used for). The MIT material is non-commercial: it stays in the bed's folder,
  never in the repo or the shipped app.
- **Check:** `PRACTICE_PLATFORM=canvas|moodle PRACTICE_COURSE=econ|soc npm run testbed:practice` reads the
  course through the app's own readers and checks it (modules, reading pages, scans, slides, due items,
  exam date, second student); `PRACTICE_SNAPSHOT_DIR=<bed>/snapshot-<course>` also saves the snapshot.
- **Cases for the eval set (12: six per platform, task types file deliverable, open writing, discussion):**
  (1) snapshots as above; (2) register the courses in the test-bed app's data folder and
  `POST /bench/course` (`mode: capture`, `ai: true`) per course; (3)
  `<bed>/practice-venv/bin/python apps/desktop/scripts/testbeds/practice-courses/make-cases.py --platform canvas|moodle`
  (the sheets are drafted from the seed and the textbooks' own summaries before any build is judged);
  (4) `npm run eval -- --case practice- --record`, then replay with `npm run eval`. A recording whose
  model reply drops a stated rule is deleted (`cassette.json`) and recorded again, never edited.
- Start a bed only while a check needs it (`colima start`), stop it after (`colima stop`).

### First-week rehearsal and tester kit (NOT-38 part rehearsal)

Both run the built app on a fresh profile against a practice school (Canvas by default, `REHEARSAL_PLATFORM=moodle`
or `--platform moodle` for Moodle), with the school address preset (`http://localhost…` is refused by the first-run
address step on purpose: real students use https) and the invented student signed in through the test bed's own
one-time session address.

- `npm run rehearsal` — a new student's first week: first run, AI key (the saved free key from the project `.env`,
  never printed), check for work, five tasks on Review first across four kinds, one Submit for me, one study session
  per course, then six more days of checking for work and studying (the Study clock moves one day at a time through
  `POST /rehearsal/clock`; the school and window keep real time). Writes `findings.md`/`findings.json` (every error,
  dead end, unclear word, silent wait over 2 minutes, free-tier stop; `rehearsal/findings.ts`), window pictures and a
  silent `rehearsal-<platform>.mp4` made from them (`rehearsal/frames-to-mp4.swift`; macOS blocks screen recording for
  agents, so the video is the app window as the harness draws it). `REHEARSAL_OUT=<folder>` picks where.
  The Canvas bed after `colima stop`/`colima start` can answer every token with 401 until `docker-compose restart web jobs` (in `~/canvas-lms-testbed/canvas-lms`).
  A free-tier stop that tells the student plainly is logged as accepted. Start the bed first (`colima start`, bring
  the bed's containers up) and stop it after (`colima stop`).
- `npm run tester:kit` — one command for a tester session: starts the practice school's VM only if it was stopped
  (and stops it on Ctrl+C), opens a fresh copy of the app with its own profile, writes `Task sheet.html` into
  `~/Documents/AutoFill tester sessions/`, opens the per-tester form (saved there as `<tester>.json` and `<tester>.md`:
  step times, where they got stuck, words they did not understand, minutes reading each result, whether they would hand
  it in). `-- --tester "Name"` names the form, `-- --platform moodle` uses Moodle.
- Hidden by default: a rehearsal run shows no window and takes no focus (`AUTOFILL_HIDDEN`, unpackaged builds only).
  `REHEARSAL_AI=stand-in` answers every model call in house (no key, no spend): the class finding and the post-button
  step are handwritten replies (`eval/inventory-reply.ts`), the rest the eval's neutral answers. Quality of the answers
  is a separate stage. A hand-in stays on the practice school, so each run submits the first text-entry assignment
  still open (Reading Questions 1, 2, then Problem Sets 3, 4); reset the school to run past them. The practice
  Canvas's discussion editor does post: Submit for me presses the open editor's own Reply, and Canvas records the
  hand-in (decisions 2026-12-21). `TESTER_KIT_QUIET=1 npm run tester:kit` checks the kit with no window and no browser
  tab.
- Both set `AUTOFILL_DEV_ALLOW_SUBMIT=1` for their own profile, which only ever points at the practice school's
  invented student, so Submit for me can be tried there (an unpackaged build otherwise runs it as Review first).

### Course grounding benchmark (whole course, offline)

Grounding (which course pages/slides reach the writer) for **every assignment of a course** at once:

```bash
# 1. Capture (live, read-only, background tabs; ~4 min for 7 assignments). Run once per mode.
curl -s -X POST http://127.0.0.1:17923/bench/course -H 'Content-Type: application/json' \
  -d '{"mode":"capture","course":"ECON-320-351","ai":false,"assignments":[{"id":"d_1","title":"…","url":"https://…","itemType":"Discussion","isDeliverable":false}]}'
# 2. Replay offline as often as you like (rules only: free and deterministic; "ai":true uses the ranker)
curl -s -X POST http://127.0.0.1:17923/bench/course -H 'Content-Type: application/json' \
  -d '{"mode":"replay","course":"ECON-320-351","ai":false}'
```

- `"label":"app-browser"` (capture and replay) saves to `<course>--<label>`: a second capture that
  leaves the course's own capture — the one eval cases point at — untouched. Used to compare the
  fallback lookup through two browsers: replay both with the same code and compare the sources.

- Capture runs the app's own grounding through a recording browser and saves every page state (per
  assignment run: LMS pages change with session state), every click result and every document fetch,
  plus what live grounding gave the writer. Saved under
  `~/Library/Application Support/@copilot/desktop/benchmark/course-capture/<course>/` — private, never
  committed.
- Replay runs the **current** grounding code in hidden windows on an isolated session whose requests
  are answered only from the capture. Log lines `[Bench] PASS|WARN|FAIL <assignment> — reasons |
  writer got: … | = live` and a JSON report in the capture folder. "not captured" = the new code
  wanted a page the capture never saw (recapture to cover it).
- Score rules (bench/grounding-batch.ts): FAIL = nothing reached the writer, a unit the prompt names
  wasn't read, or the assignment's own page was used as material; WARN = only admin/overview pages,
  or a whole-course prompt drawing on < 2 units.
- Fidelity: rules-mode replay matched live on 7/7 ECON 320 assignments (2026-12-10). With AI ranking
  the verdicts match but the exact pages can differ (the model's picks vary run to run).
- `"judge":true` (with `"ai":true`) adds the grounding judge (portal/fallback/grounding-judge.ts): after the
  lookup a model checks "is this enough for this prompt, what's missing, what should the writer get?",
  may send the navigator for what's missing (≤ 2 rounds), and picks the writer's sources inside the
  rule guard rails. Judged replays reuse the AI capture's pages first; the summary also counts
  **noise** — to-do/list pages, thin pages and other assignments' prompts that reached the writer.

### Past and closing courses (read-only, hidden, names and grades out)

One of the student's own courses read into private test material: the course's data as a course
snapshot an eval case reads offline (`eval/course-snapshot-fetch.ts`), and each activity's page and
the pages that list its due dates as a page capture. D2L Brightspace only. Read-only: the
connector's GETs, and pages opened in tabs never shown; nothing is clicked or typed; no model is asked.
A discussion topic's own page is not opened (the portal can mark its posts read, which the teacher
sees); its words are in the snapshot.

```bash
PAST_COURSES_PORTAL=https://lms.example.edu/ PAST_COURSES_DATA=<new folder> bash apps/desktop/scripts/past-courses/app.sh
curl -s http://127.0.0.1:17973/bench/enrolled-courses        # every course: code, dates, open or closed, past
curl -s -X POST http://127.0.0.1:17973/bench/past-courses -H 'Content-Type: application/json' -d '{"ous":["12345"]}'
curl -s http://127.0.0.1:17973/bench/past-courses            # report: saved, left out, replays the same
curl -s -X POST http://127.0.0.1:17973/bench/course -H 'Content-Type: application/json' \
  -d @<new folder>/benchmark/past-courses/<course>/capture-request.json   # the pages, nothing clicked
```

- A second app on its own data folder and port 17973, hidden (`AUTOFILL_HIDDEN=1`); with
  `AUTOFILL_HIDDEN_SHOW_SIGN_IN=1` the portal's sign-in window is the one window shown
  (`browser/hidden-sign-in.ts`), and the student signs in there. Stop the app and delete its data
  folder afterwards: the folder holds the signed-in session.
- Before anything is written, the student's own name, sign-in name, student number and email, the
  names of everyone else in the course (the whole class list, teachers too, since a course may list
  its students under any role, and discussion post authors not on it: a student who left) and the
  student's own grade values (each grade item, each assignment's score on its own points when its
  grade item counts other points, and the final grade) are replaced with stand-ins
  ("Student One", "Peer Classmate1", "–"), in file addresses too; every other name in a written list
  that holds one of them (a group roster: names separated by commas, semicolons or colons) becomes
  "Peer", and grade and comment fields of the portal's answers are
  emptied (`bench/private-scrub.ts`). The words stay in memory only, so a capture with
  `"scrub":true` is refused after the app restarts: run `POST /bench/past-courses` again first. A
  document that is not text (PDF, Word, slides) is left out when its text layer names someone or
  shows a grade (a syllabus or slides naming the teacher among them), and otherwise saved byte for
  byte; pages with no text layer, and a document whose text cannot be read, are counted as not
  checked. Only a text, JSON, XML or JavaScript body in UTF-8 is rewritten: an Office file's type
  names XML but the file is a ZIP archive. A request that brought no body (failed, or over the
  session fetch's size limit) is not saved and is counted as `notFetched`. A score is replaced when
  the page draws its parts as separate elements too (`<label>96</label><label> / </label>…`, a D2L
  assignment list). The student's initials, drawn where a profile picture has no photo, become
  "SO". Not caught: a name or grade in a picture, a classmate's initials, a grade shown as letters
  only, a quiz score that is not in the grade book, a nickname written outside a list of names. The app's
  log line `… reading (classmates from class list: N …)` shows how many names were taken.
- After the write, the snapshot is read again from itself and compared with the live read (course
  tree, due dates and states, files): `replay.same` in the report.
- Saved under `<data folder>/benchmark/past-courses/<course>/` (`snapshot/`, `items.json`,
  `capture-request.json`) and `benchmark/course-capture/<course>/`: private, never committed. Copy
  what you keep into the student's data folder before deleting the second app's.
- UH Lamaku closes a course to its students when its end date passes: the enrollment list still
  names it (`canAccess: false`) and every read answers 403. Save a course before its end date. In
  a course still open, an assignment folder whose own end date has passed answers its submit page
  with "Not authorized" (403); the capture keeps that page as the portal drew it.

## 7. Report

Compare the new deliverable with the previous ones: real course material used (which docs, how many
characters), citation accuracy (no invented publishers/years), the case drawn from course material,
no fabricated statistics, layout variety. Classify remaining problems by bucket (A–D, see AGENTS.md).

## Windows build

- **Build (works on a Mac, no Windows needed):** `npm run package:win` makes the unsigned NSIS installer in `apps/desktop/release/`. Check its contents anywhere with `node apps/desktop/scripts/windows-install-check/run.mjs --layout apps/desktop/release/win-unpacked` (exe present, text-recognition engine, English model, page-picture thread and pdf.js files unpacked).
- **Install and run (Windows only):** `npm run package:win:check` installs the installer silently into a throwaway folder, runs the installed app's `--self-check`, and uninstalls. `npm run sim:student` (set `SIM_REQUIRE_CLEAN=1` to fail on friction) runs the mock-portal student on the unpackaged app: the packaged app deliberately has no test harness. `.github/workflows/windows.yml` runs all three; it is manual until the account has free Actions minutes.
- **Not possible free on a Mac:** Wine runs the NSIS installer's file steps but not Electron's Chromium (no D3D11), and a Windows VM needs a Windows image and sign-in. Real Windows confirmation is the owner's PC.
